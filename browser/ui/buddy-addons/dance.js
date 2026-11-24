// Example buddy add-on (README "Buddy add-ons"): a little dance. Runs in a worker: only
// registerAnimation, the rig and ctx are available (no DOM, network or Node).
registerAnimation("dance", {
  duration: 3.2,
  update(t, rig, ctx) {
    const beat = t * Math.PI * 2 * 1.6; // ~96 bpm
    const k = ctx.k; // smaller moves with reduced motion
    rig.body.x += Math.sin(beat / 2) * 0.12 * k;
    rig.body.y += Math.abs(Math.sin(beat)) * 0.07 * k;
    rig.body.rotZ += Math.sin(beat / 2) * 0.16 * k;
    rig.body.rotY += Math.sin(beat / 4) * 0.5 * k;
    rig.body.squash *= 1 + Math.sin(beat) * 0.05 * k;
    rig.head.rotZ -= Math.sin(beat / 2) * 0.12 * k;
    rig.arms.left.raise += 1.6 + Math.sin(beat) * 0.6;
    rig.arms.right.raise += 1.6 - Math.sin(beat) * 0.6;
    rig.arms.left.swing += Math.cos(beat / 2) * 0.5;
    rig.arms.right.swing -= Math.cos(beat / 2) * 0.5;
    rig.eyes.happy = 1;
    rig.mouth.smile = 1;
    rig.hem.amp *= 1.6;
    rig.particles.sparkle = 1.6;
    if (ctx.once("start")) ctx.emit("sparkles", 12);
  },
});
