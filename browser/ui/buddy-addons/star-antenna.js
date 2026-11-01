// Example accessory add-on (README "Buddy add-ons"): a springy antenna with a glowing star on top.
// Runs in a worker with a safe subset of three.js; the wardrobe lists it with the hats.
registerAccessory({
  id: "star-antenna",
  name: "Star antenna",
  slot: "hat",
  anchor: "head-top", // the top of the dome
  build(THREE) {
    const g = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: 0xd8dde6, metalness: 1, roughness: 0.25 });
    const glow = new THREE.MeshStandardMaterial({ color: 0x332200, emissive: 0xffd34d, emissiveIntensity: 2.4 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.025, 20), metal);
    const stalk = new THREE.Group(); stalk.name = "stalk";
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.18, 8), metal);
    rod.position.y = 0.09;
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.035, 0), glow);
    star.name = "star"; star.position.y = 0.2; star.scale.set(1, 1.2, 0.5);
    stalk.add(rod, star);
    g.add(base, stalk);
    return g;
  },
  // Every frame (in the worker): the stalk wobbles, the star spins. Transforms come back to the ghost.
  update(t, obj, ctx) {
    const stalk = obj.getObjectByName("stalk"), star = obj.getObjectByName("star");
    const k = ctx.low ? 0 : 1;
    stalk.rotation.z = Math.sin(t * 3.1) * 0.12 * k;
    stalk.rotation.x = Math.sin(t * 2.3 + 1) * 0.08 * k;
    star.rotation.y = t * 2;
  },
});
