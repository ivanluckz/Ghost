package dev.blaise.ghost

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class BuddyPhysicsTest {
    @Test fun snapsToNearerEdge() { assertEquals(Pt(0f, 100f), BuddyPhysics.snap(10f, 100f, 1080f, 2000f, 64f)); assertEquals(Pt(1016f, 100f), BuddyPhysics.snap(900f, 100f, 1080f, 2000f, 64f)) }
    @Test fun clampsVertically() { assertEquals(Pt(0f, 0f), BuddyPhysics.snap(0f, -50f, 1080f, 2000f, 64f)); assertEquals(Pt(0f, 1936f), BuddyPhysics.snap(0f, 5000f, 1080f, 2000f, 64f)) }
    @Test fun flickCarriesMomentum() { assertEquals(Pt(1016f, 150f), BuddyPhysics.flickTarget(200f, 100f, 4000f, 200f, 1080f, 2000f, 64f)) }
    @Test fun restoreDefaultsAndClamps() { assertEquals(Pt(0.92f * 1080f, 0.6f * 2000f), BuddyPhysics.restore(null, null, 1080f, 2000f, 64f)); assertEquals(Pt(1016f, 1936f), BuddyPhysics.restore(1f, 1f, 1080f, 2000f, 64f)) }
    @Test fun dragSlop() { assertFalse(BuddyPhysics.isDrag(3f, 3f, 5f)); assertTrue(BuddyPhysics.isDrag(4f, 4f, 5f)) }
}
