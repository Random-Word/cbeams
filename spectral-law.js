// Rules v18 module spectral signatures ("discrete-kind-v1"): one shared,
// dependency-free law used by the physical lanes, evidence projection,
// command validation and captain conditions. Every module emits only in its
// kind's band. Deceivers transform real returns or radiate a separate passive
// wavefront. Readouts are measured band SNRs, never hidden module truth.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SpectralLaw = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const development = typeof require === "function" ? require("./dev-flags.cjs").devFlags : {};
  const TAU = 2 * Math.PI;
  const BANDS = Object.freeze(["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead", "quantum-endpoint"]);
  const BAND_COUNT = BANDS.length;
  const KIND_BAND = Object.freeze(Object.fromEntries(BANDS.map((kind, index) => [kind, index])));
  const BAND = Object.freeze({ drive: 0, sensor: 1, laser: 2, shield: 3, deceiver: 4, capture: 5, warhead: 6, quantumEndpoint: 7 });
  // Steady activity added to a module's cold level (per module, source units of
  // `signature`). Capture extraction and warhead detonation are the existing
  // extraction/transient amplitudes; they are listed for the ordering only.
  const ACTIVITY = Object.freeze({ driveWarm: 6, activeSensor: 1, laserEnabled: .3, shieldRaised: .5,
    deceiverTasked: .3, jam: 5, jamLeakage: .02, laserPulse: .15, warheadDetonation: 60 });
  const LAW = Object.freeze({
    id: "discrete-kind-v1", version: 1, bands: BAND_COUNT,
    coldSignature: .05, concealGain: 24, projectionGain: .3,
    presenceThreshold: 3, calibrationError: .15, weakMargin: 1.5,
    maxTaskBands: 7, automaticAllocation: true, bandMemorySeconds: 60, defaultConceal: Object.freeze(["deceiver"]),
    defaultProject: Object.freeze(["drive", "laser"]), projectOffset: .15, displacementCap: .35,
    // Active returns add an unconcealable, spectrum-free reflection per unit
    // cross-section: a standard 1.2-radius hull (Σσ = 1.44) reflects .3.
    reflection: .3 / 1.44,
    // Echo cross-section follows live hardware: each module with hp > 0 adds
    // moduleCrossSection; ablated modules add nothing. The reference is an
    // 8-module hull (the default 125-point fleet averages 8.3 modules per hull),
    // which keeps the standard Σσ = 1.44, so σ ∝ live module count.
    referenceModules: 8,
    moduleCrossSection: 1.44 / 8,
    // Round-trip active law: a transmitter of beam gain G_tx illuminates a
    // scatterer at R_tx with G_tx·(activeReference/R_tx)², which reflects
    // reflection·σ·illumination/R_rx² to the receiver. Monostatic echoes fall
    // as 1/R⁴; activeReference (km) calibrates a cued single-sensor beam on a
    // standard hull to lock near laser reach (~1,800 km).
    activeReference: 150,
    // Receiver jam rejection: residual jam noise J saturates at this multiple
    // of the thermal floor, so close range burns through
    // instead of a self-screening jammer being a perfect cloak.
    jamCeiling: 120,
    // Home-on-jam: a jammer's own jam is signal for its passive bearing, which
    // tightens with that return's SNR up to √homeOnJamCap (8×) better than the
    // threshold bearing. It never yields range.
    homeOnJamCap: 64,
    homeOnActiveCap: 64,
    activity: ACTIVITY,
  });
  function bandOf(kind) { return Object.hasOwn(KIND_BAND, kind) ? KIND_BAND[kind] : -1; }
  function emissionBand(kind) { return kind === "warhead" ? BAND.warhead : kind === "breach-spool" ? BAND.drive : BAND.laser; }
  // Highest steady amplitude a band can show without hidden activity: the cap
  // for projected bands. Capture and warhead are capped at the cold level: a
  // Hull band projection cannot reproduce capture activity or a detonation.
  const STEADY = Object.freeze([ACTIVITY.driveWarm, ACTIVITY.activeSensor, ACTIVITY.laserEnabled, ACTIVITY.shieldRaised,
    ACTIVITY.deceiverTasked, 0, 0, 0]);
  function activeLevel(band, law = LAW) { return law.coldSignature + (STEADY[band] || 0); }
  function gain(width) { return Math.min(8, TAU / Math.max(width, .05)); }
  // One deceiver task contributes n·G_d·w_d to each listed band, w_d = 1/|bands|.
  function taskLoad(count, width, pairs) { return pairs > 0 ? count * gain(width) / pairs : 0; }
  const ALLOCATIONS = Object.freeze(["manual", "cloak-vessel", "hide-identity"]);
  const EFFECTS = Object.freeze(["none", "conceal", "displace", "jam", "project"]);
  const IDENTITY = (1 << BAND.warhead) | (1 << BAND.capture) | (1 << BAND.laser) | (1 << BAND.shield);
  const TASKABLE = (1 << BAND.quantumEndpoint) - 1;
  function automatic(task) { return task.allocation === "cloak-vessel" || task.allocation === "hide-identity"; }
  function allocationIssue(task) {
    if (task.allocation === undefined) return null;
    if (!ALLOCATIONS.includes(task.allocation)) return ["allocation", `Choose ${ALLOCATIONS.join(", ")}.`];
    if (task.effect !== "conceal") return ["allocation", "Allocation requires effect:'conceal'; omit allocation for other effects."];
    if (automatic(task)) {
      for (const key of ["concealBands", "projectBands"]) if (task[key] != null)
        return [key, "Automatic allocation cannot use manual lists; clear both lists with null in the same patch."];
    }
    return null;
  }
  function deceptionIssue(task, law = LAW) {
    const allocation = allocationIssue(task);
    if (allocation) return allocation;
    const { effect, bearingOffset, concealBands, projectBands } = task;
    if (bearingOffset !== undefined) {
      if (!Number.isFinite(bearingOffset) || Math.abs(bearingOffset) > .5 || effect === "project" && Math.abs(bearingOffset) < .01)
        return ["bearingOffset", effect === "project" ?
          "Project needs a finite offset with magnitude .01–.5 radians." : "Displace needs a finite offset from −.5 to .5 radians."];
    }
    if (effect === "project") {
      if (task.mode !== "fixed" && task.mode !== "track") return ["mode", "Project needs fixed or track pointing."];
      if (task.mode === "track" && !task.targetId) return ["targetId", "Choose a delivered or public pointing target for track mode."];
      if (concealBands != null) return ["concealBands", "Project cannot conceal bands."];
      if (projectBands != null && (!Array.isArray(projectBands) || !projectBands.length ||
          projectBands.length > law.maxTaskBands || new Set(projectBands).size !== projectBands.length ||
          projectBands.some(kind => bandOf(kind) < 0 || kind === "quantum-endpoint")))
        return ["projectBands", "Project needs 1–7 distinct taskable module bands."];
    } else if (effect !== "conceal" && (concealBands != null || projectBands != null))
      return [concealBands != null ? "concealBands" : "projectBands", "Band lists require conceal or project."];
    return null;
  }
  function signalTarget(task, self) {
    return task.signalTargetId === "self" ? self : task.signalTargetId ?? task.targetId ?? self;
  }
  function selfRadiating(task) { return task.effect === "jam" || task.effect === "project"; }
  function displacementAt(count, deceiverWidth, sensorWidth, requested, base = .075, law = LAW) {
    const capability = Math.min(law.displacementCap, base * Math.sqrt(count * gain(deceiverWidth) / Math.sqrt(gain(sensorWidth))));
    return requested === undefined ? capability : Math.sign(requested) * Math.min(Math.abs(requested), capability);
  }
  function taskDisplacement(task, sensorWidth, base, law = LAW) {
    const count = task.groupCount ?? task.count;
    return count > 0 ? displacementAt(count, task.width, sensorWidth, task.bearingOffset, base, law) * task.count / count : 0;
  }
  function displacementBias(bias = 0, law = LAW) {
    return Math.max(-law.displacementCap, Math.min(law.displacementCap, bias));
  }
  function overlapFraction(heading, width, emitterHeading, emitterWidth) {
    if (emitterWidth >= TAU) return 1;
    if (width >= TAU) return emitterWidth / TAU;
    const raw = Math.abs((heading - emitterHeading) % TAU), distance = Math.min(raw, TAU - raw);
    const half = width / 2, other = emitterWidth / 2;
    return (arcIntersection(distance, half, other) + arcIntersection(distance - TAU, half, other)) / width;
  }
  const arcIntersection = (d, a, b) => Math.max(0, Math.min(a, d + b) - Math.max(-a, d - b));
  // Order by the point where a band enters the active set, including any
  // fixed manual load in its starting denominator.
  function allocateInto(amplitude, manual, budget, preset, out, order, roots, law = LAW) {
    out.fill(0);
    let mask = preset === "hide-identity" ? IDENTITY : TASKABLE;
    if (mask === IDENTITY && !(amplitude[BAND.warhead] > 0 || amplitude[BAND.capture] > 0 ||
      amplitude[BAND.laser] > 0 || amplitude[BAND.shield] > 0)) mask = TASKABLE;
    const g = law.concealGain;
    let length = 0;
    for (let b = 0; b < BAND.quantumEndpoint; b++) {
      if (!(mask & 1 << b) || !(amplitude[b] > 0)) continue;
      const root = roots[b] = Math.sqrt(amplitude[b]), base = 1 + g * manual[b];
      let j = length++;
      while (j > 0 && root * (1 + g * manual[order[j - 1]]) > roots[order[j - 1]] * base) {
        order[j] = order[j - 1]; j--;
      }
      order[j] = b;
    }
    let base = g * budget, sum = 0, k = 0, active = 0;
    for (; active < length; active++) {
      const b = order[active], denominator = 1 + g * manual[b];
      if (active && k * roots[b] <= denominator) break;
      base += denominator; sum += roots[b]; k = base / sum;
    }
    for (let i = 0; i < active; i++) {
      const b = order[i];
      out[b] = Math.max(0, k * roots[b] - 1 - g * manual[b]) / g;
    }
    return active;
  }
  const workspace = () => ({ amplitude: new Float64Array(BAND_COUNT), manual: new Float64Array(BAND_COUNT),
    order: new Uint8Array(BAND_COUNT), roots: new Float64Array(BAND_COUNT), output: new Float64Array(BAND_COUNT),
    cohorts: [], reserve: [] });
  function reserveLoads(work, capacity, cohorts) {
    while (work.reserve.length < capacity) work.reserve.push(new Array(BAND_COUNT).fill(0));
    while (work.cohorts.length < cohorts)
      work.cohorts.push({ amplitude: new Float64Array(BAND_COUNT), manual: new Float64Array(BAND_COUNT) });
  }
  const matchesCone = (a, b) => a.width === b.width && (a.width >= TAU || (a.heading - b.heading) % TAU === 0);
  // Own-source publication: cache the input lanes, never a receiver or a range.
  // A published load vector is immutable by ownership and shared by cohort spans.
  function allocateGroups(work, bands, sensors, groups, self, sensorPower, law, length = groups.length) {
    let next = 0;
    for (let i = 0; i < length; i++) {
      const task = groups[i];
      if (!automatic(task) || task.effect !== "conceal" || !(task.count > 0) || signalTarget(task, self) !== self) continue;
      let first = i, count = 0;
      for (let j = 0; j < length; j++) {
        const peer = groups[j];
        if (peer.effect === "conceal" && peer.count > 0 && peer.allocation === task.allocation &&
            signalTarget(peer, self) === self && matchesCone(peer, task)) {
          if (j < first) first = j;
          count += peer.count;
        }
      }
      if (first < i) {
        task.autoLoads = groups[first].autoLoads; task.autoShare = groups[first].autoShare;
        continue;
      }
      const { amplitude, manual, order, roots } = work;
      amplitude.set(bands); manual.fill(0);
      for (const source of sensors) {
        const sensor = source.window || source;
        if (sensor.active)
          amplitude[BAND.sensor] += (sensor.count ?? 1) * activeEmission(sensor.width, sensorPower) *
            overlapFraction(task.heading, task.width, sensor.heading, sensor.width);
      }
      for (let j = 0; j < length; j++) {
        const peer = groups[j];
        if (peer.effect !== "conceal" || !(peer.count > 0) || automatic(peer) || !matchesCone(peer, task) ||
            signalTarget(peer, self) !== self) continue;
        const concealed = peer.concealBands ?? law.defaultConceal;
        const load = taskLoad(peer.count, peer.width, concealed.length + (peer.projectBands?.length ?? 0));
        for (const band of concealed) manual[bandOf(band)] += load;
      }
      const row = work.cohorts[next++] ||= { amplitude: new Float64Array(BAND_COUNT), manual: new Float64Array(BAND_COUNT) };
      const budget = count * gain(task.width);
      let changed = row.budget !== budget || row.preset !== task.allocation;
      for (let b = 0; !changed && b < BAND.quantumEndpoint; b++)
        changed = row.amplitude[b] !== amplitude[b] || row.manual[b] !== manual[b];
      if (changed) {
        const out = work.output;
        const active = allocateInto(amplitude, manual, budget, task.allocation, out, order, roots, law);
        if (active) {
          const loads = work.reserve.pop() || new Array(BAND_COUNT);
          for (let b = 0; b < BAND_COUNT; b++) loads[b] = out[b];
          row.loads = loads;
        } else row.loads = null;
        row.amplitude.set(amplitude); row.manual.set(manual); row.budget = budget; row.preset = task.allocation;
      }
      task.autoLoads = row.loads; task.autoShare = 1 / count;
    }
  }
  function cloakSource() {
    return { bands: new Float64Array(BAND_COUNT), work: workspace(), tasks: [], taskCount: 0, groups: [], groupCount: 0,
      sensors: [], reserveThrough: -Infinity };
  }
  function stageCloakGroups(source, groups) {
    source.groupCount = groups.length;
    for (let i = 0; i < groups.length; i++) {
      const task = groups[i], row = source.groups[i] ||= {};
      row.effect = task.effect; row.allocation = task.allocation; row.count = task.count;
      row.heading = task.heading; row.width = task.width; row.targetId = signalTarget(task, source.id);
      row.concealBands = task.concealBands; row.projectBands = task.projectBands;
      row.autoLoads = undefined; row.autoShare = undefined;
    }
  }
  // Pool by protected hull before allocating a matching cone's budget. Only
  // these source-time rows may own the immutable load vectors sent into history.
  function allocateSources(sources, sensorPower, law, boundary = -Infinity, reservation = 0, captureEmission) {
    for (const source of sources.values()) source.taskCount = source.automaticCount = 0;
    for (const source of sources.values()) {
      for (let i = 0; i < source.groupCount; i++) {
        const group = source.groups[i];
        if (group.effect !== "conceal" || !(group.count > 0)) continue;
        group.autoLoads = undefined; group.autoShare = undefined;
        if (!source.alive) continue;
        const target = sources.get(group.targetId);
        if (!target?.alive || source.side !== target.side || source.layer !== target.layer) continue;
        target.tasks[target.taskCount++] = group;
        if (automatic(group)) target.automaticCount++;
      }
    }
    for (const target of sources.values()) {
      const count = target.automaticCount;
      if (!count) continue;
      if (boundary > target.reserveThrough) {
        reserveLoads(target.work, count * (reservation + 2 * target.modules.length + 4), count);
        target.reserveThrough = boundary;
      }
      const coldCapture = target.bands[BAND.capture];
      if (captureEmission && coldCapture > 0) for (const m of target.modules)
        if (m.type === "capture" && m.hp > 0) target.bands[BAND.capture] += captureEmission(m.id);
      allocateGroups(target.work, target.bands, target.sensors, target.tasks, target.id, sensorPower, law, target.taskCount);
      target.bands[BAND.capture] = coldCapture;
    }
  }
  function transmission(load, sensorWidth, law = LAW) {
    return load > 0 ? 1 / (1 + law.concealGain * load / gain(sensorWidth)) : 1;
  }
  function projection(band, load, law = LAW) {
    return load > 0 ? Math.min(activeLevel(band, law), law.projectionGain * load) : 0;
  }
  // Same form as Combat.sensorResponse for one band.
  function expectedSNR({ amplitude, range, width, duty = 1, count = 1, jam = 0, signalScale = 2000000 }) {
    return amplitude * signalScale * duty * gain(width) * count / (Math.max(1, range * range) * (1 + jam));
  }
  function noiseSigma(mu, law = LAW) { return Math.sqrt(1 + law.calibrationError * law.calibrationError * mu * mu); }
  // Abramowitz–Stegun 7.1.26 (|error| < 1.5e-7): deterministic across hosts.
  function phi(x) {
    const z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + .3275911 * z);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-z * z);
    return x >= 0 ? .5 * (1 + erf) : .5 * (1 - erf);
  }
  function confidence(measured, law = LAW) { return phi(measured - law.presenceThreshold); }
  function presenceProbability(mu, law = LAW) { return phi((mu - law.presenceThreshold) / noiseSigma(mu, law)); }
  function jamNoise(jam, law = LAW) { return Math.min(jam, law.jamCeiling); }
  // Jam (v18) depends on both windows. A jam task of n modules and window w_j
  // radiates n·jamPower·G(w_j) inside that window (360° → G = 1; 45° → 8) and
  // nothing outside it. The receiver weighs it in receive-gain units, like the
  // signal (SNR = G_rx·signal/(1 + J)): an in-window jammer counts ×G_rx, so a
  // narrow window gains no S/J against it; a sidelobe jammer counts ×1, i.e.
  // rejected by 1/G_rx relative to in-window. A 360° receiver and 360° jammer
  // give J = n·jamPower·S/R_j² = n·10·(1,000 km/R_j)² (jamPower 5, S = 2e6),
  // saturating at the ceiling inside ~816 km per jammer.
  function jamEmission(count, width = TAU, jamPower = 5) { return count * jamPower * gain(width); }
  function jamWeight(rxWidth = TAU, inWindow = true) { return inWindow ? gain(rxWidth) : 1; }
  function jamAt(count, range, { jamPower = 5, signalScale = 2000000, jammerWidth = TAU, rxWidth = TAU, inWindow = true } = {}) {
    return jamEmission(count, jammerWidth, jamPower) * jamWeight(rxWidth, inWindow) * signalScale / Math.max(1, range * range);
  }
  // Jam at 1 km from a number (already weighted) or jamAt options with `count`.
  const jamAt1Of = jam => typeof jam === "number" ? jam : jam ? jamAt(jam.count ?? 1, 1, jam) : 0;
  // Home-on-jam: one return's own jam is signal, not noise. Rays carry their
  // source module's weighted share (`jamShare`); the return excludes the shares
  // of every source combined into it (all jammers on one hull, or co-located
  // hulls the receiver cannot resolve). A spatially resolved jammer is another
  // return, so its share stays in J_other. Returns capped J_other and own share.
  function otherJam(total, rays, law = LAW) {
    let own = 0;
    for (const ray of rays) if (ray.jamShare > 0) own += ray.jamShare;
    return { own, jam: jamNoise(Math.max(0, total - own), law) };
  }
  // Active illumination of a scatterer at rangeTx by one transmitting module
  // whose actual active window is `width` rad wide (G_tx = gain(width)).
  function illumination(width, rangeTx, law = LAW) {
    return gain(width) * law.activeReference * law.activeReference / Math.max(1, rangeTx * rangeTx);
  }
  // Echo power at the receiver (source units, before S/gain/duty/count):
  // reflection·σ·Σillumination/R_rx². Spectrum-free and unconcealable.
  function moduleCrossSection(hp, law = LAW) { return hp > 0 ? law.moduleCrossSection : 0; }
  function hullCrossSection(inventory, law = LAW) {
    let sum = 0;
    for (const m of inventory || []) sum += moduleCrossSection(m?.hp, law);
    return sum;
  }
  function echo(crossSection, illuminationSum, rangeRx, law = LAW) {
    return law.reflection * crossSection * illuminationSum / Math.max(1, rangeRx * rangeRx);
  }
  // Directed emission of one active sensor module toward a receiver inside its
  // beam: radiated power sensorPower/10 concentrated by the same gain G_tx.
  function activeEmission(width, sensorPower = 10) { return sensorPower / 10 * gain(width); }
  const root4 = r4 => r4 > 1 ? Math.sqrt(Math.sqrt(r4)) : r4 > 0 ? 1 : 0;
  // r⁴ constant of a monostatic/coincident active lock: SNR = k4/(R⁴(1+J)).
  function activeK4({ crossSection, txWidth, rxWidth = txWidth, transmitters = 1, count = 1, duty = 1,
    signalScale = 2000000, minSNR = .08 }, law = LAW) {
    return law.reflection * crossSection * gain(txWidth) * transmitters * law.activeReference * law.activeReference *
      signalScale * gain(rxWidth) * count * duty / minSNR;
  }
  // Monostatic single-return active detection radius at fixed jam J (e.g. a
  // stand-off jammer): R = (k4/(1+J))^¼.
  function activeRange(options, law = LAW) {
    return root4(activeK4(options, law) / (1 + (options.jam || 0)));
  }
  // Self-screening burn-through radius: r⁴·(1 + min(J1/r², ceiling)) = k4, with
  // J1 = jamAt(n, 1, {jammerWidth, rxWidth, inWindow}) or those options.
  function jammedActiveRadius(k4, jam = 0, law = LAW) {
    const jamAt1 = jamAt1Of(jam);
    const free = jamAt1 > 0 ? 2 * k4 / (jamAt1 + Math.sqrt(jamAt1 * jamAt1 + 4 * k4)) : Math.sqrt(k4);
    const r2 = jamAt1 > 0 && free < jamAt1 / law.jamCeiling ? Math.sqrt(k4 / (1 + law.jamCeiling)) : free;
    return r2 > 1 ? Math.sqrt(r2) : r2 > 0 ? 1 : 0;
  }
  // Radius r where r²·(1 + J(r)) = k for jam J(r) = min(jamAt1/r², ceiling):
  // k = A·S·G·n/θ for classification, n·(σ_lock/σ_bearing)² for a lock.
  function jammedRadius(k, jam = 0, law = LAW) {
    const jamAt1 = jamAt1Of(jam);
    const r2 = k - jamAt1 >= jamAt1 / law.jamCeiling ? k - jamAt1 : k / (1 + law.jamCeiling);
    return r2 > 1 ? Math.sqrt(r2) : r2 > 0 ? 1 : 0;
  }
  // Median classification radius: μ = θ (P(present) = 1/2).
  function classificationRange({ amplitude, width, duty = 1, count = 1, jam = 0, signalScale = 2000000 }, law = LAW) {
    const r2 = amplitude * signalScale * duty * gain(width) * count / ((1 + jam) * law.presenceThreshold);
    return r2 > 1 ? Math.sqrt(r2) : r2 > 0 ? 1 : 0;
  }
  // A concealed band reads present only inside r_f(N) = r_f(1)·√N for N
  // same-aperture sensor modules; r_f/r_b0 = √T for the unconcealed range r_b0.
  function foolRange({ amplitude, width, deceiverCount = 1, deceiverWidth = width, bands = 1, sensors = 1,
    duty = 1, jam = 0, signalScale = 2000000 }, law = LAW) {
    const T = transmission(taskLoad(deceiverCount, deceiverWidth, bands), width, law);
    return classificationRange({ amplitude: amplitude * T, width, duty, count: sensors, jam, signalScale }, law);
  }
  function convincingRange({ band, width, deceiverCount = 1, deceiverWidth = width, bands = 1, sensors = 1,
    duty = 1, jam = 0, signalScale = 2000000 }, law = LAW) {
    const p = projection(band, taskLoad(deceiverCount, deceiverWidth, bands), law);
    return classificationRange({ amplitude: p, width, duty, count: sensors, jam, signalScale }, law);
  }
  // Integer avalanche hash of numeric words; never string-derived per band.
  function hash(seed, a, b) {
    let h = Math.imul(((seed >>> 0) ^ 2166136261) >>> 0, 16777619) >>> 0;
    for (const word of [a, b]) {
      h = Math.imul((h ^ (word >>> 0)) >>> 0, 16777619) >>> 0;
      h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
    }
    return h >>> 0;
  }
  // Standard normal draw for one band of one admitted return: seed_b = mix(reportSeed, 0xB0 + b).
  function bandNormal(reportSeed, band) {
    const u1 = (hash(reportSeed, 0xB0 + band, 1) + .5) / 4294967296, u2 = (hash(reportSeed, 0xB0 + band, 2) + .5) / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(TAU * u2);
  }
  // FNV-1a over an existing object-lane noise key, computed once per admitted return.
  function stringSeed(seed, text) {
    let h = (seed >>> 0) ^ 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  // Received band power vector (already 1/r² and T_b/p_b transformed, as
  // pooled by resolveReturns) → expected band SNRs with the scalar response's
  // gain/duty/count/jam terms → measured readout. Returns plain numbers. The
  // deceiver band carries the jam energy itself, so jam does not mask it: a
  // jammer cannot hide behind its own noise.
  // Operator-only work meter: executed readouts in this isolate, never world,
  // runner or observation state. Callers read deltas around a measured span.
  const METER = { bandReadouts: 0, bandDraws: 0 };
  function readoutMeter() {
    return { v: 1, coverage: "band-readout-v1",
      scope: "isolate-wide executed SpectralLaw.readout calls (one per admitted spectral return, " + BAND_COUNT +
        " band normal draws each); excludes other worker isolates",
      bandReadouts: METER.bandReadouts, bandDraws: METER.bandDraws };
  }
  function readout(bandPower, { width, duty = 1, count = 1, jam = 0, signalScale = 2000000 }, reportSeed, law = LAW) {
    if (development.metrics) METER.bandReadouts++;
    const clear = signalScale * duty * gain(width) * count, scale = clear / (1 + jam);
    const snr = new Array(BAND_COUNT);
    let present = 0;
    for (let b = 0; b < BAND_COUNT; b++) {
      const mu = (bandPower[b] || 0) * (b === BAND.deceiver ? clear : scale);
      const m = mu + bandNormal(reportSeed, b) * noiseSigma(mu, law);
      snr[b] = m;
      if (m >= law.presenceThreshold) present |= 1 << b;
    }
    if (development.metrics) METER.bandDraws += BAND_COUNT;
    return { snr, present };
  }
  const round3 = x => {
    if (!Number.isFinite(x) || x === 0) return 0;
    const digits = 2 - Math.floor(Math.log10(Math.abs(x)));
    const factor = 10 ** Math.max(-6, Math.min(12, digits));
    return Math.round(x * factor) / factor;
  };
  // Observation field: bounded 8 measured SNRs (3 s.f.), presence mask and θ.
  function spectrumEvidence({ snr, present }, law = LAW) {
    return { law: law.id, snr: snr.map(round3), present, theta: law.presenceThreshold };
  }
  function validSpectrum(value) {
    return !!value && typeof value === "object" && Array.isArray(value.snr) && value.snr.length === BAND_COUNT &&
      value.snr.every(Number.isFinite) && Number.isInteger(value.present) && value.present >= 0 && value.present < 1 << BAND_COUNT &&
      Number.isFinite(value.theta);
  }
  // Contact summary fused over ≤ bandMemorySeconds of readouts by age. State
  // follows the latest readout (present | weak | not-detected); confidence is
  // the larger of the latest readout's margin and earlier present readouts
  // decayed linearly by age. not-detected reports an upper bound on that band's
  // fraction of the return (θ / total SNR), never "absent" or "concealed".
  function fuseBands(previous, spectrum, epoch, totalSNR, law = LAW) {
    if (!validSpectrum(spectrum) || !Number.isFinite(epoch)) return previous || null;
    const result = {};
    const bound = Number.isFinite(totalSNR) && totalSNR > 0 ? Math.min(1, spectrum.theta / totalSNR) : 1;
    for (let b = 0; b < BAND_COUNT; b++) {
      const kind = BANDS[b], m = spectrum.snr[b], present = (spectrum.present & 1 << b) !== 0;
      const prior = previous?.[kind];
      const age = prior && Number.isFinite(prior.presentEpoch) ? epoch - prior.presentEpoch : Infinity;
      const retained = age >= 0 && age <= law.bandMemorySeconds ? prior.presentConfidence * (1 - age / law.bandMemorySeconds) : 0;
      const latest = confidence(m, law);
      const presentEpoch = present ? epoch : age <= law.bandMemorySeconds ? prior.presentEpoch : null;
      const presentConfidence = present ? latest : age <= law.bandMemorySeconds ? prior.presentConfidence : null;
      const state = present ? "present" : m >= spectrum.theta - law.weakMargin || retained > 0 ? "weak" : "not-detected";
      result[kind] = { state, confidence: round3(Math.max(latest, retained)), snr: round3(m), epoch,
        ...(presentEpoch !== null ? { presentEpoch, presentConfidence: round3(presentConfidence) } : {}),
        ...(state === "not-detected" ? { upperBound: round3(bound) } : {}) };
    }
    return result;
  }
  function validBands(value) {
    return !!value && typeof value === "object" && BANDS.every(kind => {
      const v = value[kind];
      return v && ["present", "weak", "not-detected"].includes(v.state) && Number.isFinite(v.confidence) && Number.isFinite(v.epoch);
    }) && Object.keys(value).every(kind => Object.hasOwn(KIND_BAND, kind));
  }
  // Effective confidence of one fused band at `now`: the latest readout and
  // the last present readout, each decayed linearly over bandMemorySeconds.
  function bandConfidence(bands, kind, now = null, law = LAW) {
    return bandEvidence(bands, kind, now, law).confidence;
  }
  // Same decayed confidence plus the measurement epoch that supplies it, so a
  // caller can bound evidence age without treating a later miss as fresh.
  function decayedBandConfidence(value, epoch, now, memory) {
    const age = now - epoch;
    return Number.isFinite(value) && age >= 0 && age <= memory ? value * (1 - age / memory) : 0;
  }
  function bandEvidence(bands, kind, now = null, law = LAW, out = {}) {
    const v = bands?.[kind];
    if (!v || !Number.isFinite(v.confidence)) { out.confidence = 0; out.epoch = null; }
    else if (now === null) { out.confidence = v.confidence; out.epoch = v.epoch; }
    else {
      const memory = law.bandMemorySeconds, latest = decayedBandConfidence(confidence(v.snr, law), v.epoch, now, memory),
        present = decayedBandConfidence(v.presentConfidence, v.presentEpoch, now, memory);
      out.confidence = present > latest ? present : latest;
      out.epoch = present > latest ? v.presentEpoch : latest > 0 ? v.epoch : null;
    }
    return out;
  }
  // Receiver-aperture deception field for one protected hull. Conceal tasks
  // load their listed bands (power split by band count); T_b and p_b are
  // finished once per aperture, so a ray costs only a table lookup.
  function fieldTarget() { return { conceal: null, project: null, displace: 0, T: null, P: null, projected: 0 }; }
  function addTask(target, count, width, concealBands, projectBands, law = LAW) {
    const conceal = concealBands ?? law.defaultConceal, project = projectBands ?? [];
    const load = taskLoad(count, width, conceal.length + project.length);
    if (!(load > 0)) return target;
    for (const kind of conceal) { const b = bandOf(kind); if (b >= 0) (target.conceal ||= new Float64Array(BAND_COUNT))[b] += load; }
    for (const kind of project) { const b = bandOf(kind); if (b >= 0) (target.project ||= new Float64Array(BAND_COUNT))[b] += load; }
    return target;
  }
  function addConcealTask(target, task, law = LAW) {
    if (!automatic(task))
      return addTask(target, task.count, task.width, task.concealBands, task.projectBands, law);
    if (task.autoLoads) {
      const loads = target.conceal ||= new Float64Array(BAND_COUNT);
      for (let b = 0; b < BAND.quantumEndpoint; b++) loads[b] += task.autoLoads[b] * (task.count * task.autoShare);
    }
    return target;
  }
  function finishTarget(target, sensorWidth, law = LAW) {
    if (target.conceal) {
      target.T = new Float64Array(BAND_COUNT);
      for (let b = 0; b < BAND_COUNT; b++) target.T[b] = transmission(target.conceal[b], sensorWidth, law);
    }
    if (target.project) {
      target.P = new Float64Array(BAND_COUNT); target.projected = 0;
      for (let b = 0; b < BAND_COUNT; b++) target.projected += target.P[b] = projection(b, target.project[b], law);
    }
    return target;
  }
  // One module ray's band contribution. `emission` is concealable source
  // amplitude in the module's band, `jam` is unconcealable jammer amplitude.
  // The jammer's broadband leakage (jamLeakage per other band) is radiated and
  // counts in the scalar power, but it is unattributable splatter, never band
  // evidence: it cannot make any band, warhead and capture included, read
  // present. Sets ray.band/bandPower and returns the scalar emitted power
  // (excluding reflection/projection).
  function emitRay(ray, band, emission, transmissionFactor, jam, inverseRange2, law = LAW) {
    ray.band = band;
    ray.bandPower = (emission * transmissionFactor + jam * (1 - law.activity.jamLeakage * (BAND_COUNT - 2))) * inverseRange2;
    return (emission * transmissionFactor + jam) * inverseRange2;
  }
  // Attach a hull's projected bands once per receiver aperture.
  function projectRay(ray, target, inverseRange2) {
    ray.extra = target.P; ray.extraScale = inverseRange2;
    return target.projected * inverseRange2;
  }
  function phantomRay(band, load, inverseRange2, law = LAW) {
    const power = load * law.projectionGain;
    return (band === BAND.capture || band === BAND.warhead ? Math.min(law.coldSignature, power) : power) * inverseRange2;
  }
  function scaleRay(ray, factor) {
    ray.power *= factor;
    if (ray.band !== undefined) { ray.bandPower *= factor; if (ray.extra) ray.extraScale *= factor; }
  }
  // Sum one pooled return's rays into its 8-band vector.
  function accumulate(bands, ray) {
    if (ray.band === undefined) return bands;
    bands[ray.band] += ray.bandPower;
    if (ray.extra) for (let b = 0; b < BAND_COUNT; b++) bands[b] += ray.extra[b] * ray.extraScale;
    return bands;
  }
  // Deception task normalisation: v18 conceal tasks carry concealBands
  // (default ["deceiver"]) and projectBands. Returns validated arrays or throws.
  function taskBands(task, law = LAW) {
    const conceal = task.concealBands == null ? [...law.defaultConceal] : task.concealBands;
    const project = task.projectBands == null ? [] : task.projectBands;
    for (const [name, list] of [["concealBands", conceal], ["projectBands", project]]) {
      if (!Array.isArray(list)) throw new Error(`${name} must be an array of module kinds.`);
      if (new Set(list).size !== list.length) throw new Error(`${name} must not repeat a band.`);
      for (const kind of list) if (bandOf(kind) < 0 || kind === "quantum-endpoint")
        throw new Error(`${name} contains unknown band "${String(kind)}"; use ${BANDS.slice(0, 7).join(", ")}.`);
    }
    if (conceal.some(kind => project.includes(kind))) throw new Error("A band cannot be both concealed and projected by one task.");
    if (!conceal.length && !project.length) throw new Error("A spectral deception task needs at least one concealBands or projectBands entry.");
    if (conceal.length + project.length > law.maxTaskBands)
      throw new Error(`A deception task may list at most ${law.maxTaskBands} bands in total; power splits across them.`);
    return { concealBands: conceal, projectBands: project };
  }
  return { BANDS, BAND_COUNT, BAND, KIND_BAND, ACTIVITY, LAW, EFFECTS, bandOf, emissionBand, activeLevel, gain, taskLoad,
    transmission, projection, expectedSNR, noiseSigma, phi, confidence, presenceProbability, jamNoise, jammedRadius, classificationRange,
    jamAt, jamEmission, jamWeight, otherJam, illumination, echo, moduleCrossSection, hullCrossSection, activeEmission, activeK4, activeRange, jammedActiveRadius,
    foolRange, convincingRange, bandNormal, stringSeed, readout, readoutMeter, spectrumEvidence, validSpectrum, fuseBands, validBands,
    bandConfidence, bandEvidence, taskBands, ALLOCATIONS, automatic, allocationIssue, deceptionIssue, signalTarget, selfRadiating,
    displacementAt, taskDisplacement, displacementBias, overlapFraction, allocateInto, workspace, reserveLoads, allocateGroups,
    cloakSource, stageCloakGroups, allocateSources,
    round3, fieldTarget, addTask, addConcealTask, finishTarget, emitRay, projectRay, phantomRay, scaleRay, accumulate };
});
