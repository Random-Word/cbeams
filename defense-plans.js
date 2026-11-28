(function (root) {
  "use strict";
  const common = {
    trackerMode: "gravity",
    laserPower: 50,
    sensorPower: 10,
    laserCadence: 0.8,
    duration: 90,
    priority: "time-to-impact",
    picketLead: 0.55,
    picketOffset: 10,
    picketWidth: 1.4,
    assumedAcceleration: 0.2,
  };
  const plans = [
    {
      id: "centralized",
      name: "Centralized fleet defense",
      description: "Keep both sensor/laser platforms with the protected fleet.",
      hypothesis: "Concentrated local coverage avoids relay delay and keeps both guns available near impact.",
      config: { ...common, layout: "fleet-only", reportLink: "local" },
      notes: [
        "Closely spaced hulls can both fall within one warhead's physical blast radius.",
        "Nearby views may both be affected by the same forward-directed deception.",
        "Baseline time-to-impact allocation can be replaced for a controlled policy comparison.",
      ],
    },
    {
      id: "warning-local",
      name: "Forward warning and local interception",
      description: "Detach one armed sensor platform forward with an outward-facing search window.",
      hypothesis: "An earlier local acquisition creates extra engagement opportunities before the missile reaches the fleet.",
      config: { ...common, layout: "warning-picket", reportLink: "local" },
      notes: [
        "The picket fires autonomously; this plan does not imply instantaneous fleet knowledge.",
        "Its forward view can face the same shield or deception as the fleet.",
        "The detached hull is outside the compact-fleet blast tag.",
      ],
    },
    {
      id: "rear-local",
      name: "Rear-facing picket ambush",
      description: "Detach one armed sensor platform and watch back toward the fleet.",
      hypothesis: "After passage, aft-aspect acquisition and fire can bypass nose shielding and fleet-directed deception.",
      config: { ...common, layout: "rear-picket", reportLink: "local" },
      notes: [
        "This is not automatically early warning: the missile must enter the rearward window.",
        "An attacker may evade the corridor, shield its rear, or overload the short engagement window.",
        "The detached hull is outside the compact-fleet blast tag.",
      ],
    },
    {
      id: "quantum-overwatch",
      name: "Quantum overwatch and concentrated guns",
      description: "Move a sensor picket forward, put both lasers on the fleet gun platform, and relay reports through a quantum pair.",
      hypothesis: "Younger offboard measurements improve fleet firing solutions while concentrating pulse energy.",
      config: { ...common, layout: "sensor-relay", reportLink: "quantum" },
      notes: [
        "Quantum transport removes relay transit, not sensor light time or processing.",
        "The two quantum endpoints cost points; they are not free in this competition.",
        "Compared with armed pickets, this trades local interception for stronger co-pointed fleet pulses.",
        "Conflicting remote and local observations still use the prototype's single-mode association.",
      ],
    },
  ];
  for (const plan of plans) {
    Object.freeze(plan.config);
    Object.freeze(plan.notes);
    Object.freeze(plan);
  }
  Object.freeze(plans);
  if (typeof module !== "undefined" && module.exports) module.exports = plans;
  else root.DefensePlans = plans;
})(typeof globalThis !== "undefined" ? globalThis : this);
