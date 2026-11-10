package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** The phone engine against a scripted desktop over an in-memory ntfy. */
class RemoteEngineTest {
    private var clock = 1_790_000_000_000L
    private val x = Fixture.obj("x25519")
    private val hostEph = RelayCrypto.ephemeralFromPrivate(Fixture.hex(x, "hostPriv"))
    private val phoneEph = RelayCrypto.ephemeralFromPrivate(Fixture.hex(x, "phonePriv"))
    private val pk = Fixture.pairingKeys
    private val sk = Fixture.sessionKeys

    private val fake = FakeTransport()
    private val loop = Loop()
    private val rec = RecordingHost()
    private val engine = RemoteEngine(State(), fake, rec, loop.post, clock = { clock })

    private fun pair(): TestHost {
        engine.hold()
        engine.dispatch(Event.StartPairing(Fixture.codeKey, "https://ntfy.sh", "Galaxy A05", "0.2.0", phoneEph, clock))
        loop.run()
        assertEquals(1, fake.subscriberCount(pk.topicH2P))
        val desk = TestHost(pk)
        val (_, hello) = desk.open(fake.bodies(pk.topicP2H).single())
        val pub = RelayCrypto.unb64url(assertIs<PhoneMessage.Hello>(hello).pub)
        val shared = RelayCrypto.sharedSecret(hostEph.privateKey, pub)
        assertEquals(sk, RelayCrypto.sessionKeys(Fixture.codeKey, shared))
        desk.seal(HostMessage.Welcome("leonis", true, RelayCrypto.b64url(hostEph.pub), clock), clock).forEach { fake.publish(pk.topicH2P, it) }
        loop.run()
        desk.keys = sk
        return desk
    }

    @Test
    fun `pair, switch topics, ignore the old key, sync`() {
        val desk = pair()
        assertEquals(Phase.PAIRED, engine.state.phase)
        assertEquals(0, fake.subscriberCount(pk.topicH2P))                 // the pairing topic is no longer read
        assertEquals(1, fake.subscriberCount(sk.topicH2P))
        assertEquals(sk, rec.persisted.last().session)

        val (header, sync) = desk.open(fake.bodies(sk.topicP2H).single())
        assertEquals(PhoneMessage.Sync, sync)
        assertEquals(2, header.seq)

        // Sealed with the old code-derived key on the session topic: dropped.
        desk.seal(HostMessage.Alerts(listOf(RelayAlert("a0", AlertLevel.ACTION, "x", "y", "t"))), clock, key = pk.keyH2P).forEach { fake.publish(sk.topicH2P, it) }
        loop.run()
        assertTrue(engine.state.alerts.isEmpty())

        val conv = ConversationSummary("c1", "Disk", "2026-10-04T08:00:00Z", Origin.USER)
        desk.seal(HostMessage.SyncResult(emptyList(), listOf(conv), HostBudget(170), clock + 60_000), clock).forEach { fake.publish(sk.topicH2P, it) }
        loop.run()
        assertEquals(listOf(conv), engine.state.conversations)
        assertEquals(60_000, engine.state.skewMs)
    }

    @Test
    fun `a failed publish keeps its reserved seq, the next message uses seq + 1 and is accepted`() {
        val desk = pair()
        fake.failNextPublishes = 1
        engine.dispatch(Event.Send("q1", "first", clock))
        loop.run()
        val failed = engine.state.items.single()
        assertEquals(ItemStatus.NOT_SENT, failed.status)
        assertEquals(3, rec.persisted.last().outSeq)

        engine.dispatch(Event.Resend("q1", "q2", asPublic = false, now = clock))
        loop.run()
        val bodies = fake.bodies(sk.topicP2H)
        assertEquals(2, bodies.size)                                        // the sync, then q2
        var g = GuardState()
        for (b in bodies) g = ReplayGuard.accept(g, Dir.PHONE, sk.keyP2H, b, clock).first
        assertEquals(4, g.lastCompletedSeq)
        val (_, req) = desk.open(bodies.last())
        assertEquals("first", assertIs<PhoneMessage.Request>(req).text)
    }

    @Test
    fun `the budget is checked against the server before a request`() {
        pair()
        fake.account = 1                                                    // ntfy says 1 left for this IP
        engine.dispatch(Event.Send("q1", "hi", clock))
        loop.run()
        assertEquals(1, fake.accountCalls)
        assertEquals(ItemStatus.NOT_SENT, engine.state.items.single().status)   // a request keeps 2 in reserve
    }

    @Test
    fun `the poll job reads what came while no stream was open`() {
        val desk = pair()
        engine.release()
        assertEquals(0, fake.subscriberCount(sk.topicH2P))
        val cr = HostMessage.ConfirmRequest("q1", ToolCallView("c1", "reminder.set", "{}"), Risk.CONFIRM, "in 1 min: test", "Set a reminder", false)
        desk.seal(cr, clock).forEach { fake.publish(sk.topicH2P, it) }
        assertEquals(1, engine.pollOnce())
        assertEquals(1, engine.state.approvals.size)
        assertEquals("approval:q1:c1", rec.notified.last().tag)
        assertTrue(rec.notified.last().denyOnly)
        assertEquals(0, engine.pollOnce())                                  // since= moved past it
    }

    @Test
    fun `logs never carry topics or keys`() {
        pair()
        engine.dispatch(Event.Send("q1", "secret words", clock))
        loop.run()
        for (l in rec.logs) {
            assertTrue(sk.topicH2P !in l && sk.topicP2H !in l && pk.topicH2P !in l && pk.topicP2H !in l, l)
            assertTrue("secret words" !in l)
        }
        assertTrue(rec.logs.isNotEmpty())
    }
}
