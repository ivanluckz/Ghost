// Example buddy add-on: a crisp salute. See README "Buddy add-ons" for the rig and ctx.
registerAnimation("salute", {
  duration: 2.2,
  fadeIn: 0.2,
  update(t, rig, ctx) {
    const up = ctx.ease.outBack(ctx.clamp(ctx.p / 0.25)) * (1 - ctx.ease.inOut(ctx.clamp((ctx.p - 0.8) / 0.2)));
    rig.arms.right.raise += 2.55 * up; // hand to the brow
    rig.arms.right.swing += 1.1 * up;
    rig.body.squash *= 1 + 0.05 * up; // stand up straight
    rig.body.rotX -= 0.05 * up;
    rig.head.rotX -= 0.08 * up;
    rig.eyes.scale *= 1 + 0.08 * up;
    rig.glow.intensity *= 1 + 0.15 * up;
  },
});
