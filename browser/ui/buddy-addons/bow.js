// Example buddy add-on: a polite bow (it used to be bow.glb, a glTF clip for the 3D ghost). See README
// "Buddy add-ons" for the rig and ctx.
registerAnimation("bow", {
  duration: 1.8,
  fadeIn: 0.15,
  update(t, rig, ctx) {
    const down = ctx.ease.inOut(ctx.clamp(ctx.p / 0.35)) * (1 - ctx.ease.inOut(ctx.clamp((ctx.p - 0.65) / 0.35)));
    rig.head.rotX += 0.9 * down;          // the head dips
    rig.body.rotX += 0.5 * down;          // the body leans in
    rig.body.squash *= 1 - 0.08 * down * ctx.k;
    rig.body.y -= 0.04 * down * ctx.k;
    rig.arms.left.raise += 0.5 * down;
    rig.arms.right.raise += 1.4 * down;   // a hand across
    rig.eyelids.close = Math.max(rig.eyelids.close, 0.8 * down);
    rig.mouth.smile = Math.max(rig.mouth.smile, down);
  },
});
