package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RemoteSessionTest {
    private val now = 1_790_000_000_000L
    private val x = Fixture.obj("x25519")
    private val phoneEph = RelayCrypto.ephemeralFromPrivate(Fixture.hex(x, "phonePriv"))
    private val hostEph = RelayCrypto.ephemeralFromPrivate(Fixture.hex(x, "hostPriv"))
    private val pk = Fixture.pairingKeys
    private val sk = Fixture.sessionKeys

    private fun publishes(step: Step) = step.effects.filterIsInstance<Effect.Publish>()
    private fun message(p: Effect.Publish): PhoneMessage = RelayJson.decodePhone(RelayJson.json.parseToJsonElement(p.json))!!

    private fun hostBody(m: HostMessage, seq: Long, key: ByteArray = sk.keyH2P, ts: Long = now): String =
        Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(m)), Dir.HOST, seq, ts, key).single()

    private fun start(): Step =
        RemoteSession.reduce(State(), Event.StartPairing(Fixture.codeKey, "https://ntfy.sh", "Galaxy A05", "0.2.0", phoneEph, now))

    private fun welcome(hostTime: Long = now) =
        HostMessage.Welcome("leonis", true, RelayCrypto.b64url(hostEph.pub), hostTime)

    private fun paired(hostTime: Long = now): State {
        val s = start().state
        return RemoteSession.reduce(s, Event.Body(hostBody(welcome(hostTime), 1, pk.keyH2P), "n1", now)).state
    }

    private var hostSeq = 10L
    private fun recv(s: State, m: HostMessage, at: Long = now): Step = RemoteSession.reduce(s, Event.Body(hostBody(m, ++hostSeq), null, at))

    @Test
    fun `pairing sends hello on the pairing topic, welcome switches to the session keys and topics`() {
        val st = start()
        assertEquals(Phase.PAIRING, st.state.phase)
        assertEquals(pk.topicH2P, RemoteSession.inboundTopic(st.state))
        // The seq is reserved (persisted) before the hello is published.
        assertIs<Effect.Persist>(st.effects[0])
        assertEquals(1, (st.effects[0] as Effect.Persist).persisted.outSeq)
        val hello = publishes(st).single()
        assertEquals(pk.topicP2H, hello.topic)
        assertContentEquals(pk.keyP2H, hello.key)
        assertEquals(1, hello.seq)
        val h = assertIs<PhoneMessage.Hello>(message(hello))
        assertEquals(Fixture.str(x, "phonePubB64"), h.pub)
        assertEquals("Galaxy A05", h.device)

        val w = RemoteSession.reduce(st.state, Event.Body(hostBody(welcome(), 1, pk.keyH2P), "n1", now))
        assertEquals(Phase.PAIRED, w.state.phase)
        assertEquals(sk, w.state.session)
        assertNull(w.state.pairing)                                        // code key and private key dropped
        assertEquals(sk.topicH2P, RemoteSession.inboundTopic(w.state))
        val persist = assertIs<Effect.Persist>(w.effects[0])
        assertEquals(sk, persist.persisted.session)
        val sync = publishes(w).single()
        assertEquals(PhoneMessage.Sync, message(sync))
        assertEquals(sk.topicP2H, sync.topic)
        assertContentEquals(sk.keyP2H, sync.key)
        assertEquals(2, sync.seq)

        // A message sealed under the old pairing key is now rejected and changes nothing.
        val old = RemoteSession.reduce(w.state, Event.Body(hostBody(welcome(), 5, pk.keyH2P), null, now))
        assertTrue(old.effects.isEmpty())
        assertEquals(1, old.state.guard.rejected[Reject.DECRYPT])
        assertEquals(sk, old.state.session)
        val stray = HostMessage.ConfirmRequest("q", ToolCallView("c", "shell", "{}"), Risk.SAFE, null, "d", false)
        val again = RemoteSession.reduce(w.state, Event.Body(hostBody(stray, 6, pk.keyH2P), null, now))
        assertTrue(again.state.approvals.isEmpty())
    }

    @Test
    fun `before pairing completes only welcome is processed`() {
        val s = start().state
        val cr = HostMessage.ConfirmRequest("q", ToolCallView("c", "shell", "{}"), Risk.SAFE, null, "d", false)
        val r = RemoteSession.reduce(s, Event.Body(hostBody(cr, 1, pk.keyH2P), null, now))
        assertTrue(r.state.approvals.isEmpty())
        assertEquals(1, r.state.stateDrops)
        assertEquals(Phase.PAIRING, r.state.phase)
    }

    @Test
    fun `a desktop rejection and an expiry end pairing`() {
        val s = start().state
        val r = RemoteSession.reduce(s, Event.Body(hostBody(HostMessage.Welcome("leonis", false, null, now), 1, pk.keyH2P), null, now))
        assertEquals(Phase.REJECTED, r.state.phase)
        assertEquals(RemoteSession.REJECTED_TEXT, r.state.notice)
        assertNull(r.state.pairing)
        val e = RemoteSession.reduce(s, Event.Tick(now + RemoteSession.PAIRING_TIMEOUT_MS + 1))
        assertEquals(Phase.EXPIRED, e.state.phase)
        assertNull(RemoteSession.inboundTopic(e.state))
    }

    @Test
    fun `requests are stamped with the host clock skew from welcome and sync_result`() {
        val slow = 30 * 60_000L                                              // the phone clock is 30 min slow
        val s = paired(hostTime = now + slow)
        assertEquals(slow, s.skewMs)
        val sent = RemoteSession.reduce(s, Event.Send("q1", "battery?", now + 1000))
        val p = publishes(sent).single()
        assertEquals(now + 1000 + slow, p.ts)
        val req = assertIs<PhoneMessage.Request>(message(p))
        assertEquals(true, req.isPrivate)
        assertNull(req.mode)                                                 // no explicit chip choice
        assertTrue("\"private\":true" in p.json)

        val sr = HostMessage.SyncResult(emptyList(), emptyList(), HostBudget(100), now + 5 * 60_000L)
        val r = recv(s, sr)
        assertEquals(5 * 60_000L, r.state.skewMs)
        assertEquals(100, r.state.hostBudget)
    }

    @Test
    fun `a request to a DANGEROUS approval needs a second tap after 2 s`() {
        var s = RemoteSession.reduce(paired(), Event.Send("q1", "clean up", now)).state
        s = recv(s, HostMessage.Working("q1", 1)).state
        assertEquals(ItemStatus.WORKING, s.items.single().status)
        val cr = HostMessage.ConfirmRequest("q1", ToolCallView("c1", "shell", """{"cmd":"rm -r x"}"""), Risk.DANGEROUS, "rm -r x", "Run a command", false)
        val got = recv(s, cr)
        val n = assertIs<Effect.Notify>(got.effects.last()).notification
        assertEquals(Channel.APPROVALS, n.channel)
        assertTrue(n.denyOnly)
        s = got.state

        val first = RemoteSession.reduce(s, Event.Approve("q1", "c1", now + 10))
        assertTrue(publishes(first).isEmpty())
        assertEquals(now + 10 + 2000, first.state.approvals.single().armedUntil)
        val early = RemoteSession.reduce(first.state, Event.Approve("q1", "c1", now + 2009))
        assertTrue(publishes(early).isEmpty())
        val yes = RemoteSession.reduce(first.state, Event.Approve("q1", "c1", now + 2010))
        assertEquals(PhoneMessage.ConfirmResponse("q1", "c1", true), message(publishes(yes).single()))
        assertTrue(yes.state.approvals.isEmpty())
        assertTrue(yes.effects.any { it is Effect.CancelNotify && it.tag == "approval:q1:c1" })
    }

    @Test
    fun `a truncated approval can only be denied`() {
        var s = RemoteSession.reduce(paired(), Event.Send("q1", "run it", now)).state
        s = recv(s, HostMessage.ConfirmRequest("q1", ToolCallView("c1", "shell", "{… (truncated: review on the desktop)"), Risk.CONFIRM, null, "Run", true)).state
        assertEquals(false, s.approvals.single().canAllow)
        val allow = RemoteSession.reduce(s, Event.Approve("q1", "c1", now + 5000))
        assertTrue(allow.effects.isEmpty())
        assertEquals(s, allow.state)
        val deny = RemoteSession.reduce(s, Event.Deny("q1", "c1", now + 5000))
        assertEquals(PhoneMessage.ConfirmResponse("q1", "c1", false), message(publishes(deny).single()))
        // The desktop approved it instead: its done closes any card still open.
        val done = recv(s, HostMessage.Done("q1", "ran", "c9", Mode.ASK, null, listOf("m")))
        assertTrue(done.state.approvals.isEmpty())
        assertTrue(done.effects.any { it is Effect.CancelNotify && it.tag == "approval:q1:c1" })
    }

    @Test
    fun `a privacy error offers Send as PUBLIC, busy shows the busy text`() {
        var s = RemoteSession.reduce(paired(), Event.Send("q1", "weather?", now)).state
        s = recv(s, HostMessage.Error("q1", ErrorKind.PRIVACY, "every routable model trains on data; switch to PUBLIC")).state
        val item = s.items.single()
        assertEquals(ItemStatus.ERROR, item.status)
        assertTrue(item.offerPublic)
        val again = RemoteSession.reduce(s, Event.Resend("q1", "q2", asPublic = true, now = now + 1))
        val req = assertIs<PhoneMessage.Request>(message(publishes(again).single()))
        assertEquals("weather?", req.text)
        assertEquals(false, req.isPrivate)
        assertEquals("q2", req.id)
        assertTrue(RemoteSession.privateFor(again.state, null))             // the chip is unchanged

        val busy = recv(again.state, HostMessage.Error("q2", ErrorKind.BUSY, "busy"))
        assertEquals(RemoteSession.BUSY_TEXT, busy.state.items.last().errorText)
    }

    @Test
    fun `PRIVATE is the default and the chips carry over from a new chat to its conversation`() {
        var s = paired()
        assertTrue(RemoteSession.privateFor(s, null))
        s = RemoteSession.reduce(s, Event.SetPrivate(false)).state
        s = RemoteSession.reduce(s, Event.SetMode(Mode.AUTO)).state            // there is no AUTO: clamped
        assertEquals(Mode.ASK, RemoteSession.modeFor(s, null))
        s = RemoteSession.reduce(s, Event.SetMode(Mode.PLAN)).state
        val sent = RemoteSession.reduce(s, Event.Send("q1", "plan my week", now))
        val req = assertIs<PhoneMessage.Request>(message(publishes(sent).single()))
        assertEquals(false, req.isPrivate)
        assertEquals(Mode.PLAN, req.mode)
        s = recv(sent.state, HostMessage.Done("q1", "ok", "c1", Mode.PLAN, null, listOf("m"))).state
        assertEquals("c1", s.current)
        assertEquals(false, RemoteSession.privateFor(s, "c1"))
        assertEquals(Mode.PLAN, RemoteSession.modeFor(s, "c1"))
        s = RemoteSession.reduce(s, Event.SelectConversation(null)).state
        assertTrue(RemoteSession.privateFor(s, null))                         // a new chat starts PRIVATE again
        s = RemoteSession.reduce(s, Event.SelectConversation("c1")).state
        assertEquals(false, RemoteSession.privateFor(s, "c1"))                 // remembered per conversation
        assertEquals(Persisted.fromJson(s.persisted().toJson(), null).privacy, s.privacy)
    }

    @Test
    fun `alerts become notifications, info ones batched into one`() {
        val a = { id: String, level: AlertLevel -> RelayAlert(id, level, "t$id", "b$id", "2026-10-04T08:00:00Z") }
        val r = recv(paired(), HostMessage.Alerts(listOf(a("1", AlertLevel.ACTION), a("2", AlertLevel.INFO), a("3", AlertLevel.INFO))))
        val ns = r.effects.filterIsInstance<Effect.Notify>().map { it.notification }
        assertEquals(listOf("alert:1", "alerts:info"), ns.map { it.tag })
        assertTrue(ns.all { it.channel == Channel.ALERTS })
        assertEquals(3, r.state.alerts.size)
        val seen = RemoteSession.reduce(r.state, Event.Seen("all", now))
        assertEquals(PhoneMessage.Seen("all"), message(publishes(seen).single()))
        assertTrue(seen.state.alerts.isEmpty())
        // A repeat of a known alert does not notify again.
        assertTrue(recv(r.state, HostMessage.Alerts(listOf(a("1", AlertLevel.ACTION)))).effects.none { it is Effect.Notify })
    }

    @Test
    fun `three unanswered syncs suggest the desktop unpaired, any answer clears it`() {
        var s = paired()                                                       // welcome already sent one sync
        s = RemoteSession.reduce(s, Event.Sync(now)).state
        assertTrue(!s.maybeUnpaired)
        s = RemoteSession.reduce(s, Event.Sync(now)).state
        assertTrue(s.maybeUnpaired)
        s = recv(s, HostMessage.SyncResult(emptyList(), emptyList(), HostBudget(5), now)).state
        assertTrue(!s.maybeUnpaired)
    }

    @Test
    fun `seqs only rise and are persisted before every publish`() {
        var s = paired()
        var last = s.outSeq
        repeat(3) { i ->
            val st = RemoteSession.reduce(s, Event.Send("q$i", "hi $i", now))
            val persistAt = st.effects.indexOfFirst { it is Effect.Persist }
            val publishAt = st.effects.indexOfFirst { it is Effect.Publish }
            assertTrue(persistAt in 0 until publishAt)
            val seq = publishes(st).single().seq
            assertEquals(last + 1, seq)
            assertEquals(seq, (st.effects[persistAt] as Effect.Persist).persisted.outSeq)
            last = seq
            s = st.state
        }
        val restored = RemoteSession.restore(Persisted.fromJson(s.persisted().toJson(), s.session))
        assertEquals(Phase.PAIRED, restored.phase)
        assertEquals(last, restored.outSeq)
        assertTrue(sk.topicH2P !in s.persisted().toJson())                  // keys and topics live in KeyVault only
    }

    @Test
    fun `the budget refuses a request when exhausted`() {
        val s = paired().let { it.copy(budget = Budget.record(it.budget, Budget.DAILY, now)) }
        val st = RemoteSession.reduce(s, Event.Send("q1", "hi", now))
        assertTrue(publishes(st).isEmpty())
        assertEquals(ItemStatus.NOT_SENT, st.state.items.single().status)
        assertEquals(RemoteSession.OUT_OF_BUDGET, st.state.items.single().errorText)
    }

    @Test
    fun `forget sends bye and clears the session but keeps counting seqs`() {
        val s = paired()
        val f = RemoteSession.reduce(s, Event.Forget(now))
        assertEquals(PhoneMessage.Bye, message(publishes(f).single()))
        assertEquals(Phase.UNPAIRED, f.state.phase)
        assertNull(f.state.session)
        assertEquals(s.outSeq + 1, f.state.outSeq)
        assertNotNull(f.effects.filterIsInstance<Effect.Persist>().singleOrNull { it.persisted.session == null })
    }
}
