// Example accessory add-on (README "Buddy add-ons"): a tabletop d20 that tumbles around the ghost.
// Orbit add-ons can be worn together with the built-in orbit effects.
registerAccessory({
  id: "d20-orbit",
  name: "Orbiting d20",
  slot: "orbit",
  build(THREE) {
    const g = new THREE.Group();
    const die = new THREE.Mesh(new THREE.IcosahedronGeometry(0.055, 0),
      new THREE.MeshPhysicalMaterial({ color: 0x7a3cff, roughness: 0.15, clearcoat: 1, emissive: 0x2a0a66, emissiveIntensity: 0.6, flatShading: true }));
    die.name = "die";
    g.add(die);
    return g;
  },
  update(t, obj) {
    const die = obj.getObjectByName("die"), a = t * 0.7;
    die.position.set(Math.sin(a) * 0.62, 0.15 + Math.sin(t * 1.9) * 0.05, Math.cos(a) * 0.45);
    die.rotation.set(t * 1.3, t * 1.7, t * 0.9);
  },
});
