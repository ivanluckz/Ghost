// Built-in buddy add-on: catching something dropped on the ghost (electron/ghost-drop.js plays it).
// Arms open wide, a happy squash as it lands, a little hop and sparkles. See README "Buddy add-ons".
registerAnimation("catch", {
  duration: 1.1,
  fadeIn: 0.08,
  fadeOut: 0.25,
  update(t, rig, ctx) {
    const open = ctx.ease.outBack(ctx.clamp(ctx.p / 0.22)) * (1 - ctx.ease.inOut(ctx.clamp((ctx.p - 0.7) / 0.3)));
    const land = ctx.ease.hump(ctx.clamp((ctx.p - 0.15) / 0.35));
    rig.arms.left.raise += 1.5 * open; rig.arms.right.raise += 1.5 * open;
    rig.arms.left.reach = Math.max(rig.arms.left.reach, 0.8 * open); rig.arms.right.reach = Math.max(rig.arms.right.reach, 0.8 * open);
    rig.body.squash *= 1 - 0.12 * land * ctx.k;
    rig.body.y += 0.06 * ctx.ease.hump(ctx.clamp((ctx.p - 0.45) / 0.4)) * ctx.k;
    rig.eyes.happy = Math.max(rig.eyes.happy, open);
    rig.mouth.smile = Math.max(rig.mouth.smile, open);
    rig.glow.intensity *= 1 + 0.35 * open;
    if (ctx.p > 0.18 && ctx.once("sparkle")) ctx.emit("sparkles", 10);
  },
});
