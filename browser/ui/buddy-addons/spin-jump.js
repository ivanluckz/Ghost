// Example buddy add-on: a crouch, a big spinning jump and a squashy landing, with sparkles.
registerAnimation("spin-jump", {
  duration: 1.6,
  update(t, rig, ctx) {
    const p = ctx.p, k = ctx.k, e = ctx.ease;
    const crouch = e.hump(ctx.clamp(p / 0.2)), air = ctx.clamp((p - 0.15) / 0.65), land = e.hump(ctx.clamp((p - 0.78) / 0.2));
    rig.body.squash *= 1 - 0.14 * crouch * k + 0.1 * e.hump(air) * k - 0.16 * land * k;
    rig.body.y += 0.45 * e.hump(air) * k - 0.04 * crouch * k;
    rig.body.rotY += Math.PI * 4 * e.inOut(air) * (ctx.reduced ? 0 : 1);
    rig.arms.left.raise += 2.4 * e.hump(air);
    rig.arms.right.raise += 2.4 * e.hump(air);
    rig.hem.amp *= 1 + 1.5 * e.hump(air);
    rig.hem.flare += 0.4 * e.hump(air);
    rig.shadow *= 1 - 0.6 * e.hump(air);
    rig.eyes.happy = e.hump(air);
    if (p > 0.78 && ctx.once("land")) ctx.emit("sparkles", 18);
  },
});
