(function (root) {
  "use strict";

  const DEFAULTS = Object.freeze({
    c: 16,
    maxSpeed: 6,
    horizon: 120,
    cadence: 8,
    noiseDegrees: 3,
    seed: 1573,
  });
  const DEFAULT_SENSORS = Object.freeze([
    Object.freeze({ id: "A", x: -170, y: -100, delay: 0 }),
    Object.freeze({ id: "B", x: 160, y: -80, delay: 10 }),
    Object.freeze({ id: "C", x: 10, y: 140, delay: 22 }),
  ]);
  const DEFAULT_SOURCE = Object.freeze({ x: -120, y: -48, vx: 2, vy: 1 });

  function assertFinite(value, name) {
    if (!Number.isFinite(value)) throw new Error(`${name} must be finite.`);
  }

  function validateConfig(config) {
    for (const key of ["c", "maxSpeed", "horizon", "cadence", "noiseDegrees"]) {
      assertFinite(config[key], key);
      if (config[key] <= 0) throw new Error(`${key} must be positive.`);
    }
    if (config.maxSpeed >= config.c) throw new Error("Speed bound must be below light speed.");
    if (!Number.isInteger(config.seed)) throw new Error("Seed must be an integer.");
  }

  function wrapAngle(angle) {
    assertFinite(angle, "Angle");
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  // Scale by c and |d| to avoid squaring large coordinates or nearly cancelling c²-|v|².
  function lightTime(x, y, vx, vy, sensorX, sensorY, receivedAt, c, a) {
    const dx = x + vx * receivedAt - sensorX;
    const dy = y + vy * receivedAt - sensorY;
    const radius = Math.hypot(dx, dy);
    if (radius === 0) return 0;
    const b = (dx / radius) * (vx / c) + (dy / radius) * (vy / c);
    const d = Math.hypot(b, Math.sqrt(a));
    return b >= 0 ? (radius / c) / (d + b) : (radius / c) * ((d - b) / a);
  }

  function retardedTime(x, y, vx, vy, sensorX, sensorY, receivedAt, c) {
    for (const [name, value] of Object.entries({ x, y, vx, vy, sensorX, sensorY, receivedAt, c })) {
      assertFinite(value, name);
    }
    if (!(c > 0)) throw new Error("Light speed must be positive.");
    const speed = Math.hypot(vx, vy);
    if (!(speed < c)) throw new Error("Retarded-time model requires sub-light velocity.");
    const a = ((c - speed) / c) * (1 + speed / c);
    const te = receivedAt - lightTime(x, y, vx, vy, sensorX, sensorY, receivedAt, c, a);
    assertFinite(te, "Computed emission time");
    return te;
  }

  function validateBank(bank, config = null) {
    if (!bank || !Number.isSafeInteger(bank.count) || bank.count <= 0) {
      throw new Error("Bank must contain at least one trajectory.");
    }
    for (const key of ["x", "y", "vx", "vy"]) {
      if (!bank[key] || bank[key].length !== bank.count) throw new Error(`Invalid bank ${key} array.`);
      for (const value of bank[key]) assertFinite(value, `Bank ${key}`);
    }
    if (config) {
      for (let i = 0; i < bank.count; i++) {
        const speed = Math.hypot(bank.vx[i], bank.vy[i]);
        if (speed > config.maxSpeed || speed >= config.c) {
          throw new Error("Bank trajectory violates the known sub-light speed bound.");
        }
      }
    }
  }

  function validateWeights(weights, count) {
    if (!weights || weights.length !== count) throw new Error("Weight array length does not match.");
    for (const weight of weights) {
      if (!Number.isFinite(weight) || weight < 0) throw new Error("Weights must be finite and nonnegative.");
    }
  }

  // Gaussian noise is wrapped on the circle. Image sums handle narrow noise; the
  // rapidly convergent Fourier form handles broad noise, including the uniform limit.
  function angularModel(sigma) {
    if (sigma <= 1) {
      const logDensity = angle => {
        const z = angle / sigma;
        const base = -0.5 * z * z;
        if (!Number.isFinite(base)) return -Number.MAX_VALUE;
        const left = (angle - 2 * Math.PI) / sigma;
        const right = (angle + 2 * Math.PI) / sigma;
        return base + Math.log1p(Math.exp(-0.5 * left * left - base) +
          Math.exp(-0.5 * right * right - base));
      };
      const peak = logDensity(0);
      return { logLikelihood: angle => logDensity(angle) - peak,
        uniform: Math.log(sigma) - 0.5 * Math.log(2 * Math.PI) - peak };
    }
    const terms = [];
    for (let k = 1; ; k++) {
      const damping = Math.exp(-0.5 * (k * sigma) ** 2);
      if (damping < 1e-16) break;
      terms.push(2 * damping);
    }
    const peak = Math.log1p(terms.reduce((sum, value) => sum + value, 0));
    return {
      logLikelihood: angle => {
        let sum = 0;
        for (let k = 0; k < terms.length; k++) sum += terms[k] * Math.cos((k + 1) * angle);
        return Math.min(0, Math.log1p(sum) - peak);
      },
      uniform: -peak,
    };
  }

  function seededRandom(seed) {
    let state = seed >>> 0;
    return function () {
      state += 0x6d2b79f5;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sensorSeed(seed, id) {
    let hash = seed >>> 0;
    for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return hash >>> 0;
  }

  function normal(random) {
    return Math.sqrt(-2 * Math.log(Math.max(random(), Number.EPSILON))) *
      Math.cos(2 * Math.PI * random());
  }

  function generateObservations(source, sensors, config = DEFAULTS) {
    validateConfig(config);
    for (const key of ["x", "y", "vx", "vy"]) assertFinite(source[key], `Source ${key}`);
    if (Math.hypot(source.vx, source.vy) > config.maxSpeed) {
      throw new Error("Source violates the exercise's known speed bound.");
    }
    const ids = new Set();
    const observations = [];
    const sigma = config.noiseDegrees * (Math.PI / 180);
    if (!(sigma > 0)) throw new Error("Angular noise is too small to represent.");
    if (!Array.isArray(sensors)) throw new Error("Sensors must be an array.");
    for (const sensor of sensors) {
      if (typeof sensor.id !== "string" || !sensor.id || ids.has(sensor.id)) {
        throw new Error("Sensors must have unique nonempty string IDs.");
      }
      ids.add(sensor.id);
      for (const key of ["x", "y", "delay"]) assertFinite(sensor[key], `Sensor ${key}`);
      if (sensor.delay < 0) throw new Error("Report delay cannot be negative.");
      const random = seededRandom(sensorSeed(config.seed, sensor.id));
      const birthArrival = Math.hypot(source.x - sensor.x, source.y - sensor.y) / config.c;
      const samples = Math.floor(config.horizon / config.cadence);
      if (!Number.isSafeInteger(samples)) throw new Error("Observation schedule is too large.");
      for (let sample = 1; sample <= samples; sample++) {
        const receivedAt = sample * config.cadence;
        const noise = normal(random);
        if (receivedAt < birthArrival) continue;
        const emittedAt = Math.max(0, retardedTime(source.x, source.y, source.vx, source.vy,
          sensor.x, sensor.y, receivedAt, config.c));
        const dx = source.x + source.vx * emittedAt - sensor.x;
        const dy = source.y + source.vy * emittedAt - sensor.y;
        assertFinite(dx, "Source-to-sensor x");
        assertFinite(dy, "Source-to-sensor y");
        if (dx === 0 && dy === 0) continue;
        assertFinite(receivedAt + sensor.delay, "Report delivery time");
        observations.push(Object.freeze({
          id: `${sensor.id}:${receivedAt}`,
          sensorId: sensor.id,
          receivedAt,
          availableAt: receivedAt + sensor.delay,
          sensorX: sensor.x,
          sensorY: sensor.y,
          bearing: wrapAngle(Math.atan2(dy, dx) + sigma * noise),
          sigma,
        }));
      }
    }
    return Object.freeze(observations.sort((a, b) => a.availableAt - b.availableAt || a.id.localeCompare(b.id)));
  }

  function createBank(maxSpeed = DEFAULTS.maxSpeed) {
    if (!(maxSpeed > 0) || !Number.isFinite(maxSpeed)) throw new Error("Invalid speed bound.");
    const velocities = [];
    for (let vx = -4; vx <= 4; vx++) {
      for (let vy = -4; vy <= 4; vy++) {
        if (Math.hypot(vx, vy) <= maxSpeed) velocities.push([vx, vy]);
      }
    }
    const count = 31 * 21 * velocities.length;
    const bank = { count, x: new Float64Array(count), y: new Float64Array(count),
      vx: new Float64Array(count), vy: new Float64Array(count) };
    let i = 0;
    for (let x = -180; x <= 180; x += 12) {
      for (let y = -120; y <= 120; y += 12) {
        for (const [vx, vy] of velocities) {
          bank.x[i] = x;
          bank.y[i] = y;
          bank.vx[i] = vx;
          bank.vy[i++] = vy;
        }
      }
    }
    return bank;
  }

  function buildCache(bank, observations, config = DEFAULTS) {
    validateConfig(config);
    validateBank(bank, config);
    if (!Array.isArray(observations)) throw new Error("Observations must be an array.");
    const ids = new Set();
    const bySensor = new Map(DEFAULT_SENSORS.map(sensor => [sensor.id, []]));
    for (const input of observations) {
      const observation = {};
      for (const key of ["id", "sensorId", "receivedAt", "availableAt", "sensorX", "sensorY", "bearing", "sigma"]) {
        observation[key] = input[key];
      }
      if (typeof observation.id !== "string" || !observation.id ||
          typeof observation.sensorId !== "string" || !observation.sensorId) {
        throw new Error("Observations require nonempty string IDs and sensor IDs.");
      }
      if (ids.has(observation.id)) throw new Error(`Duplicate observation: ${observation.id}`);
      ids.add(observation.id);
      for (const key of ["receivedAt", "availableAt", "sensorX", "sensorY", "bearing", "sigma"]) {
        assertFinite(observation[key], `Observation ${key}`);
      }
      if (observation.sigma <= 0 || observation.receivedAt < 0 ||
          observation.availableAt < observation.receivedAt) {
        throw new Error("Observation has invalid noise or delivery timing.");
      }
      const stream = bySensor.get(observation.sensorId) || [];
      stream.push(Object.freeze(observation));
      bySensor.set(observation.sensorId, stream);
    }
    const streams = new Map();
    let bytes = 0;
    let saturated = 0;
    const a = new Float64Array(bank.count);
    for (let i = 0; i < bank.count; i++) {
      const speed = Math.hypot(bank.vx[i], bank.vy[i]);
      a[i] = ((config.c - speed) / config.c) * (1 + speed / config.c);
    }
    for (const [sensorId, stream] of bySensor) {
      stream.sort((a, b) => a.availableAt - b.availableAt || a.id.localeCompare(b.id));
      let previous = new Float32Array(bank.count);
      const prefixes = [];
      const birthArrivals = new Float64Array(bank.count);
      let sensorX;
      let sensorY;
      for (const observation of stream) {
        if (sensorX !== observation.sensorX || sensorY !== observation.sensorY) {
          sensorX = observation.sensorX;
          sensorY = observation.sensorY;
          for (let i = 0; i < bank.count; i++) {
            birthArrivals[i] = Math.hypot(bank.x[i] - sensorX, bank.y[i] - sensorY) / config.c;
          }
        }
        const angleModel = angularModel(observation.sigma);
        const likelihood = new Float32Array(bank.count);
        for (let i = 0; i < bank.count; i++) {
          if (!Number.isFinite(previous[i])) {
            likelihood[i] = -Infinity;
            continue;
          }
          // For a sub-light worldline, t_emit>=0 iff reception is at/after the
          // birth flash's arrival. This equivalent test avoids roundoff rejection at t_emit=0.
          if (observation.receivedAt < birthArrivals[i]) {
            likelihood[i] = -Infinity;
            continue;
          }
          const te = Math.max(0, observation.receivedAt - lightTime(bank.x[i], bank.y[i], bank.vx[i], bank.vy[i],
            observation.sensorX, observation.sensorY, observation.receivedAt, config.c, a[i]));
          assertFinite(te, "Computed emission time");
          const dx = bank.x[i] + bank.vx[i] * te - observation.sensorX;
          const dy = bank.y[i] + bank.vy[i] * te - observation.sensorY;
          assertFinite(dx, "Candidate-to-sensor x");
          assertFinite(dy, "Candidate-to-sensor y");
          const error = wrapAngle(observation.bearing - Math.atan2(dy, dx));
          // Undefined direction at coincidence is uninformative (uniform), not a perfect fit.
          const value = previous[i] + (dx === 0 && dy === 0 ? angleModel.uniform :
            angleModel.logLikelihood(error));
          // Numeric saturation must not turn very unlikely noisy bearings into hard exclusions.
          if (value < -3.4028234663852886e38) saturated++;
          likelihood[i] = Math.max(-3.4028234663852886e38, value);
        }
        prefixes.push(Object.freeze({ observation, count: prefixes.length + 1, likelihood }));
        bytes += likelihood.byteLength;
        previous = likelihood;
      }
      streams.set(sensorId, Object.freeze(prefixes));
    }
    return { bank, streams, c: config.c, bytes, saturated };
  }

  function latestPrefix(stream, cutoff) {
    assertFinite(cutoff, "Knowledge cutoff");
    if (!Array.isArray(stream)) throw new Error("Sensor stream must be an array.");
    let low = 0;
    let high = stream.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (stream[mid].observation.availableAt <= cutoff) low = mid + 1;
      else high = mid;
    }
    return low ? stream[low - 1] : null;
  }

  function infer(cache, selectedSensors, cutoff, rangeAssumption = null) {
    assertFinite(cutoff, "Knowledge cutoff");
    const { bank } = cache;
    if (!selectedSensors || typeof selectedSensors === "string" ||
        typeof selectedSensors[Symbol.iterator] !== "function") {
      throw new Error("Selected sensors must be an iterable of sensor IDs.");
    }
    const selected = [...new Set(selectedSensors)].sort();
    const prefixes = [];
    for (const id of selected) {
      if (typeof id !== "string" || !id) throw new Error("Selected sensors require nonempty string IDs.");
      const stream = cache.streams.get(id);
      if (!stream) throw new Error(`Unknown sensor: ${id}`);
      const prefix = latestPrefix(stream, cutoff);
      if (prefix) prefixes.push(prefix);
    }
    const count = prefixes.reduce((sum, prefix) => sum + prefix.count, 0);
    let reference = null;
    if (rangeAssumption !== null) {
      if (typeof rangeAssumption !== "object") throw new Error("Range assumption must be an object.");
      const { min, max, sensorId } = rangeAssumption;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) {
        throw new Error("Range assumption requires 0 <= minimum <= maximum.");
      }
      if (!selected.includes(sensorId)) throw new Error("Range reference sensor must be included.");
      reference = prefixes.find(prefix => prefix.observation.sensorId === sensorId)?.observation;
      if (!reference) throw new Error("No delivered reference observation for the range assumption.");
    }
    const logWeights = new Float64Array(bank.count);
    let peak = -Infinity;
    let bestIndex = null;
    let supported = 0;
    for (let i = 0; i < bank.count; i++) {
      let value = 0;
      for (const prefix of prefixes) value += prefix.likelihood[i];
      if (reference && Number.isFinite(value)) {
        const te = Math.max(0, retardedTime(bank.x[i], bank.y[i], bank.vx[i], bank.vy[i],
          reference.sensorX, reference.sensorY, reference.receivedAt, cache.c));
        const range = (reference.receivedAt - te) * cache.c;
        assertFinite(range, "Assumed source range");
        const tolerance = 16 * Number.EPSILON * Math.max(1, range,
          rangeAssumption.min, rangeAssumption.max);
        if (range < rangeAssumption.min - tolerance || range > rangeAssumption.max + tolerance) {
          value = -Infinity;
        }
      }
      logWeights[i] = value;
      if (Number.isFinite(value)) supported++;
      if (value > peak) {
        peak = value;
        bestIndex = i;
      }
    }
    const weights = new Float64Array(bank.count);
    if (!Number.isFinite(peak)) {
      return { weights, count, supported: 0, ess: 0, bestRms: null, bestIndex: null,
        bestBearingCount: 0, prefixes,
        error: "No sampled trajectory satisfies the selected constraints. Remove the range assumption or revise the model; an empty grid is not proof of physical impossibility." };
    }
    let total = 0;
    for (let i = 0; i < bank.count; i++) {
      weights[i] = Math.exp(logWeights[i] - peak);
      total += weights[i];
    }
    let squaredSum = 0;
    for (let i = 0; i < bank.count; i++) {
      weights[i] /= total;
      squaredSum += weights[i] * weights[i];
    }
    // A fit diagnostic for the MAP sample, not a confidence/calibration score or log-density RMS.
    let residualNorm = 0;
    let bestBearingCount = 0;
    for (const prefix of prefixes) {
      const stream = cache.streams.get(prefix.observation.sensorId);
      for (let j = 0; j < prefix.count; j++) {
        const observation = stream[j].observation;
        const te = Math.max(0, retardedTime(bank.x[bestIndex], bank.y[bestIndex], bank.vx[bestIndex], bank.vy[bestIndex],
          observation.sensorX, observation.sensorY, observation.receivedAt, cache.c));
        const dx = bank.x[bestIndex] + bank.vx[bestIndex] * te - observation.sensorX;
        const dy = bank.y[bestIndex] + bank.vy[bestIndex] * te - observation.sensorY;
        if (dx === 0 && dy === 0) continue;
        const residual = wrapAngle(observation.bearing - Math.atan2(dy, dx)) / observation.sigma;
        residualNorm = Math.hypot(residualNorm, residual);
        bestBearingCount++;
      }
    }
    return { weights, count, supported, ess: 1 / squaredSum,
      bestRms: bestBearingCount ? residualNorm / Math.sqrt(bestBearingCount) : null,
      bestIndex, bestBearingCount, prefixes, error: null };
  }

  function project(bank, weights, epoch, bounds, columns = 96, rows = 72) {
    assertFinite(epoch, "View epoch");
    validateBank(bank);
    validateWeights(weights, bank.count);
    for (const key of ["minX", "maxX", "minY", "maxY"]) assertFinite(bounds[key], `Bounds ${key}`);
    if (!(bounds.maxX > bounds.minX && bounds.maxY > bounds.minY) ||
        !Number.isSafeInteger(columns) || columns <= 0 || !Number.isSafeInteger(rows) || rows <= 0 ||
        !Number.isSafeInteger(columns * rows) ||
        !Number.isFinite(bounds.maxX - bounds.minX) || !Number.isFinite(bounds.maxY - bounds.minY)) {
      throw new Error("Invalid display grid.");
    }
    const cells = new Float64Array(columns * rows);
    let outside = 0;
    let meanX = 0;
    let meanY = 0;
    for (let i = 0; i < bank.count; i++) {
      const weight = weights[i];
      if (!weight) continue;
      const x = bank.x[i] + bank.vx[i] * epoch;
      const y = bank.y[i] + bank.vy[i] * epoch;
      assertFinite(x, "Projected x");
      assertFinite(y, "Projected y");
      meanX += weight * x;
      meanY += weight * y;
      if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) outside += weight;
      else {
        const column = Math.min(columns - 1,
          Math.floor((x - bounds.minX) / (bounds.maxX - bounds.minX) * columns));
        const row = Math.min(rows - 1,
          Math.floor((bounds.maxY - y) / (bounds.maxY - bounds.minY) * rows));
        cells[row * columns + column] += weight;
      }
    }
    return { cells, columns, rows, outside, meanX, meanY };
  }

  function weightedQuantiles(values, weights, quantiles = [0.05, 0.5, 0.95]) {
    if (!values || !Number.isSafeInteger(values.length)) throw new Error("Values must be an array.");
    validateWeights(weights, values.length);
    for (const value of values) assertFinite(value, "Quantile value");
    if (!Array.isArray(quantiles) || quantiles.some(q => !Number.isFinite(q) || q < 0 || q > 1)) {
      throw new Error("Quantiles must be probabilities between zero and one.");
    }
    const order = [];
    let total = 0;
    let largestWeight = 0;
    for (const weight of weights) largestWeight = Math.max(largestWeight, weight);
    for (let i = 0; i < values.length; i++) {
      if (weights[i] > 0) {
        order.push(i);
        total += weights[i] / largestWeight;
      }
    }
    if (!order.length) return null;
    order.sort((a, b) => values[a] - values[b]);
    const result = new Array(quantiles.length);
    const requests = quantiles.map((q, i) => ({ q, i })).sort((a, b) => a.q - b.q);
    let index = 0;
    let mass = weights[order[0]] / largestWeight;
    for (const { q, i } of requests) {
      while (mass < q * total && index < order.length - 1) mass += weights[order[++index]] / largestWeight;
      result[i] = values[order[index]];
    }
    return result;
  }

  function observationSummary(cache, result, sensorId) {
    if (typeof sensorId !== "string" || !cache.streams.has(sensorId)) {
      throw new Error(`Unknown sensor: ${sensorId}`);
    }
    validateWeights(result.weights, cache.bank.count);
    const reference = result.prefixes.find(prefix => prefix.observation.sensorId === sensorId);
    if (!reference || result.error) return null;
    const observation = reference.observation;
    const { bank } = cache;
    const ranges = new Float64Array(bank.count);
    const emissionTimes = new Float64Array(bank.count);
    for (let i = 0; i < bank.count; i++) {
      if (!result.weights[i]) continue;
      const candidateTime = retardedTime(bank.x[i], bank.y[i], bank.vx[i], bank.vy[i],
        observation.sensorX, observation.sensorY, observation.receivedAt, cache.c);
      const te = cache.extended ? candidateTime : Math.max(0, candidateTime);
      emissionTimes[i] = te;
      ranges[i] = (observation.receivedAt - te) * cache.c;
    }
    return { observation, range: weightedQuantiles(ranges, result.weights),
      emittedAt: weightedQuantiles(emissionTimes, result.weights),
      ...(cache.extended ? { interpretation: "Hypothetical direct-path source time/range at the last exposure; an empty or clutter return does not establish a real emission." } : {}) };
  }

  const TAU = 2 * Math.PI;
  const RAD = Math.PI / 180;
  const EXTENDED_LIMITATIONS = Object.freeze([
    "Controlled one-target angular-statistic experiment; source existence and association are assumed, not inferred.",
    "Fast internal scans use midpoint exposure quadrature and duty intrinsicWidth/windowWidth; no additional sweep control. Active transmit and receive scan phases are assumed independent; aligned monostatic scans can differ.",
    "Gaussian noise trials have unlocalized uniform-circle bearings; a signal-dependent angular mixture is a controlled approximation, not a full clutter/association engine.",
    "Direct friendly illuminator beacons and direct jammer signatures are diagnosed but not associated as extra target returns.",
    "Continuous active illumination has no coded pulse or measured range channel; known schedules only enter candidate-path likelihoods.",
    "Calibrated receiver noise is conditioned on, not independent evidence identifying a jammer.",
    "Displacement is a constant apparent-bearing bias on selected outgoing rays with unchanged path time; concealment attenuates outgoing signal power. These are bounded sandbox transformations, not a gravitational ray tracer.",
    "Constant velocity, static sensors, direct Euclidean rays; no orbital dynamics, multiple paths, spectral discrimination or maneuver inference.",
    "Finite trajectory bank can deplete or miss viable modes; no smoothing or adaptive refinement is implied.",
    "Posterior is conditional on analyst-selected luminosity, reflectivity, lifetime and deception parameters, with uniform prior mass on supplied bank entries; nuisance branches are not marginalized.",
  ]);

  function immutable(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(immutable);
      Object.freeze(value);
    }
    return value;
  }

  function positive(value, name, allowZero = false) {
    assertFinite(value, name);
    if (allowZero ? value < 0 : value <= 0) throw new Error(`${name} must be ${allowZero ? "nonnegative" : "positive"}.`);
    return value;
  }

  function angleOption(input, key, fallback) {
    const value = input[`${key}Deg`] === undefined ? (input[key] ?? fallback) : input[`${key}Deg`] * RAD;
    assertFinite(value, key);
    return value;
  }

  function directional(input, defaults, horizon) {
    const value = { ...defaults, ...input };
    value.width = angleOption(input, "width", defaults.width);
    value.heading = angleOption(input, "heading", defaults.heading);
    if (!(value.width > 0 && value.width <= TAU)) throw new Error("Directional width must be in (0, 360 degrees].");
    if (!["fixed", "track"].includes(value.orientation)) throw new Error("Orientation must be fixed or track.");
    value.contact = input.trackContact ?? input.contact ?? defaults.contact ?? null;
    if (value.orientation === "track") {
      if (!value.contact) throw new Error("Tracking needs an explicitly declared known contact position.");
      assertFinite(value.contact.x, "Contact x");
      assertFinite(value.contact.y, "Contact y");
      value.contact = { x: value.contact.x, y: value.contact.y };
    }
    value.start = input.start ?? defaults.start ?? 0;
    value.end = input.end ?? defaults.end ?? horizon;
    assertFinite(value.start, "Start");
    assertFinite(value.end, "End");
    if (value.start < 0 || value.end < value.start) throw new Error("Invalid emission interval.");
    value.pointingSchedule = (input.pointingSchedule ?? defaults.pointingSchedule ?? []).map(entry => {
      const time = entry.time ?? entry.at;
      assertFinite(time, "Pointing schedule time");
      return { time, heading: angleOption(entry, "heading", 0) };
    }).sort((a, b) => a.time - b.time);
    return value;
  }

  function normalizeDeceiver(input = {}, horizon = DEFAULTS.horizon) {
    const value = directional(input, { mode: "none", orientation: "fixed", heading: 0,
      width: Math.PI / 2, power: 180000, attenuation: 0.15, bias: 0.25,
      start: 0, end: horizon, contact: null }, horizon);
    if (!["none", "conceal", "displace", "jam"].includes(value.mode)) throw new Error("Unknown deceiver mode.");
    positive(value.power, "Deceiver power", true);
    positive(value.attenuation, "Attenuation", true);
    if (value.attenuation > 1) throw new Error("Attenuation must be in [0,1].");
    value.bias = angleOption(input, "bias", 0.25);
    return value;
  }

  function createExtendedScenario(input = {}) {
    const config = { ...DEFAULTS, exposureDuration: DEFAULTS.cadence, quadrature: 3,
      distanceFloor: 10, ...input.config };
    if (input.noiseDegrees !== undefined) config.noiseDegrees = input.noiseDegrees;
    validateConfig(config);
    positive(config.exposureDuration, "Exposure duration");
    positive(config.distanceFloor, "Distance floor");
    if (config.exposureDuration > config.cadence) throw new Error("Exposure duration cannot exceed cadence.");
    if (!Number.isInteger(config.quadrature) || config.quadrature < 1 || config.quadrature > 9) {
      throw new Error("Quadrature must be an integer from 1 to 9.");
    }
    if (config.horizon / config.cadence > 10000) throw new Error("Exposure schedule is too large.");
    const source = { ...DEFAULT_SOURCE, brightness: 180000, reflectivity: 1,
      start: 0, end: config.horizon, ...input.source };
    for (const key of ["x", "y", "vx", "vy", "start", "end"]) assertFinite(source[key], `Source ${key}`);
    positive(source.brightness, "Source brightness", true);
    positive(source.reflectivity, "Reflectivity", true);
    if (source.start < 0 || source.end < source.start) throw new Error("Invalid source emission interval.");
    if (Math.hypot(source.vx, source.vy) > config.maxSpeed) throw new Error("Source exceeds speed bound.");
    const ids = new Set();
    const sensors = (input.sensors ?? DEFAULT_SENSORS).map((raw, index) => {
      const fallback = DEFAULT_SENSORS.find(sensor => sensor.id === raw.id) ?? DEFAULT_SENSORS[index] ?? {};
      const sensor = directional(raw, { ...fallback, enabled: true, mode: "passive",
        orientation: "fixed", heading: Math.atan2(DEFAULT_SOURCE.y - (raw.y ?? fallback.y), DEFAULT_SOURCE.x - (raw.x ?? fallback.x)),
        width: Math.PI / 2, intrinsicWidth: Math.PI / 30, noiseFloor: 1, threshold: 2.5,
        illuminationPower: input.illuminationPower ?? 2e9, start: 0, end: config.horizon }, config.horizon);
      if (typeof sensor.id !== "string" || !sensor.id || ids.has(sensor.id)) throw new Error("Sensors need unique IDs.");
      ids.add(sensor.id);
      for (const key of ["x", "y", "delay"]) assertFinite(sensor[key], `Sensor ${key}`);
      positive(sensor.delay, "Delay", true);
      if (!["passive", "active"].includes(sensor.mode)) throw new Error("Sensor mode must be passive or active.");
      sensor.intrinsicWidth = angleOption(raw, "intrinsicWidth", Math.PI / 30);
      if (!(sensor.intrinsicWidth > 0 && sensor.intrinsicWidth <= TAU)) throw new Error("Invalid intrinsic width.");
      positive(sensor.noiseFloor, "Noise floor");
      positive(sensor.threshold, "Threshold", true);
      positive(sensor.illuminationPower, "Illumination power", true);
      return sensor;
    });
    if (sensors.length !== 3) throw new Error("Extended lab requires exactly three static sensors.");
    return immutable({ config, source, sensors, deceiver: normalizeDeceiver(input.deceiver, config.horizon) });
  }

  function pointing(device, x, y, time) {
    if (device.orientation === "track") return Math.atan2(device.contact.y - y, device.contact.x - x);
    let heading = device.heading;
    for (const entry of device.pointingSchedule) {
      if (entry.time > time) break;
      heading = entry.heading;
    }
    return heading;
  }

  function inArc(bearing, heading, width) {
    return Math.abs(principalAngle(bearing - heading)) <= width / 2 + 1e-12;
  }

  function principalAngle(angle) {
    if (angle >= -Math.PI && angle <= Math.PI) return angle;
    if (Math.abs(angle) < 1e6) return angle - TAU * Math.round(angle / TAU);
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  function alive(device, time) {
    return time >= device.start - 1e-12 && time <= device.end + 1e-12;
  }

  // Receiver time fixes scatter/emission time. Each static illuminator's transmit
  // time is then exactly scatterTime - outboundDistance/c (not receiver time).
  function extendedGeometry(candidate, receiver, instruments, time, model) {
    const te = retardedTime(candidate.x, candidate.y, candidate.vx, candidate.vy,
      receiver.x, receiver.y, time, model.c);
    const x = candidate.x + candidate.vx * te;
    const y = candidate.y + candidate.vy * te;
    const dx = x - receiver.x;
    const dy = y - receiver.y;
    const rangeSquared = Math.max(model.distanceFloor ** 2, dx * dx + dy * dy);
    let illumination = 0;
    for (const emitter of instruments) {
      if (!emitter.enabled || emitter.mode !== "active") continue;
      const ox = x - emitter.x;
      const oy = y - emitter.y;
      const transmittedAt = te - Math.hypot(ox, oy) / model.c;
      if (!alive(emitter, transmittedAt) ||
          !inArc(Math.atan2(oy, ox), pointing(emitter, emitter.x, emitter.y, transmittedAt), emitter.width)) continue;
      illumination += emitter.illuminationPower * TAU / emitter.width /
        Math.max(model.distanceFloor ** 2, ox * ox + oy * oy);
    }
    return { te, x, y, bearing: Math.atan2(dy, dx), rangeSquared, illumination };
  }

  function responseAt(geometry, receiver, time, model) {
    const { source, deceiver } = model;
    let attenuation = 1;
    let bias = 0;
    let jam = 0;
    const outwardBearing = Math.atan2(receiver.y - geometry.y, receiver.x - geometry.x);
    if (alive(source, geometry.te) && alive(deceiver, geometry.te) &&
        inArc(outwardBearing, pointing(deceiver, geometry.x, geometry.y, geometry.te), deceiver.width)) {
      if (deceiver.mode === "conceal") attenuation = deceiver.attenuation;
      if (deceiver.mode === "displace") bias = deceiver.bias;
      if (deceiver.mode === "jam" &&
          inArc(geometry.bearing, pointing(receiver, receiver.x, receiver.y, time), receiver.width)) {
        jam = deceiver.power * TAU / deceiver.width / geometry.rangeSquared;
      }
    }
    const bearing = wrapAngle(geometry.bearing + bias);
    const power = alive(source, geometry.te) &&
      inArc(bearing, pointing(receiver, receiver.x, receiver.y, time), receiver.width) ?
      attenuation * (source.brightness + source.reflectivity * geometry.illumination) / geometry.rangeSquared : 0;
    return { power, bearing, jam };
  }

  function exposureResponse(candidate, exposure, instruments, model, geometries = null) {
    const receiver = exposure.instrument;
    let power = 0;
    let jam = 0;
    let bx = 0;
    let by = 0;
    for (let q = 0; q < exposure.quadrature; q++) {
      const time = exposure.exposureStart + (q + 0.5) *
        (exposure.exposureEnd - exposure.exposureStart) / exposure.quadrature;
      const geometry = geometries ? geometries(q) : extendedGeometry(candidate, receiver, instruments, time, model);
      const response = responseAt(geometry, receiver, time, model);
      power += response.power;
      jam += response.jam;
      bx += response.power * Math.cos(response.bearing);
      by += response.power * Math.sin(response.bearing);
    }
    const duty = Math.min(1, receiver.intrinsicWidth / receiver.width);
    const integration = (exposure.exposureEnd - exposure.exposureStart) * duty;
    const noise = Math.sqrt(receiver.noiseFloor ** 2 + jam / exposure.quadrature);
    const mean = power / exposure.quadrature * Math.sqrt(integration) / (exposure.noise ?? noise);
    assertFinite(noise, "Computed receiver noise");
    assertFinite(mean, "Computed signal statistic");
    return { mean, noise, bearing: Math.atan2(by, bx) };
  }

  function bearingSigma(instrument, measuredZ) {
    return Math.max(0.1 * RAD, instrument.intrinsicWidth / Math.max(1, Math.abs(measuredZ)));
  }

  function simulateExposures(scenario) {
    // Re-normalization copies caller-owned records before evidence is frozen.
    const world = createExtendedScenario(scenario);
    const { config, source, sensors, deceiver } = world;
    const model = { c: config.c, distanceFloor: config.distanceFloor, source, deceiver };
    const exposures = [];
    const returns = [];
    for (const sensor of sensors) {
      if (!sensor.enabled) continue;
      for (let receivedAt = config.cadence; receivedAt <= config.horizon; receivedAt += config.cadence) {
        const random = seededRandom(sensorSeed(config.seed, `${sensor.id}:extended:${receivedAt}`));
        const exposureStart = receivedAt - config.exposureDuration;
        const exposure = { id: `${sensor.id}:extended:${receivedAt}`, exposureId: `${sensor.id}:extended:${receivedAt}`,
          sensorId: sensor.id, receivedAt, availableAt: receivedAt + sensor.delay,
          sensorX: sensor.x, sensorY: sensor.y, exposureStart, exposureEnd: receivedAt,
          quadrature: config.quadrature, c: config.c, maxSpeed: config.maxSpeed,
          distanceFloor: config.distanceFloor, horizon: config.horizon,
          instrument: sensor, illuminators: sensors, mode: sensor.mode,
          headingRad: pointing(sensor, sensor.x, sensor.y, receivedAt), widthRad: sensor.width,
          threshold: sensor.threshold, dutyFraction: Math.min(1, sensor.intrinsicWidth / sensor.width),
          effectiveIntegration: config.exposureDuration * Math.min(1, sensor.intrinsicWidth / sensor.width) };
        const response = exposureResponse(source, exposure, sensors, model);
        exposure.noise = response.noise;
        exposure.noiseCalibration = { standardDeviation: response.noise, method: "ideal contemporaneous receiver calibration" };
        const measuredZ = response.mean + normal(random);
        exposure.measuredZ = null;
        exposure.registeredReturn = null;
        if (measuredZ >= exposure.threshold) {
          exposure.measuredZ = measuredZ;
          const sigma = bearingSigma(sensor, measuredZ);
          const mixture = 1 - 1 / (1 + response.mean ** 2);
          const bearing = random() < mixture ? wrapAngle(response.bearing + sigma * normal(random)) :
            (random() * TAU - Math.PI);
          const registeredReturn = immutable({ id: `${exposure.id}:return`, returnId: `${exposure.id}:return`,
            exposureId: exposure.id, sensorId: sensor.id, receivedAt, availableAt: exposure.availableAt,
            sensorX: sensor.x, sensorY: sensor.y, bearing, measuredBearing: bearing,
            sigma, measuredZ: exposure.measuredZ, measuredStatisticZ: exposure.measuredZ });
          exposure.registeredReturn = registeredReturn;
          exposure.bearing = bearing;
          exposure.sigma = sigma;
          returns.push(registeredReturn);
        }
        exposures.push(immutable(exposure));
      }
    }
    exposures.sort((a, b) => a.availableAt - b.availableAt || a.id.localeCompare(b.id));
    returns.sort((a, b) => a.availableAt - b.availableAt || a.id.localeCompare(b.id));
    return immutable({ exposures, returns, diagnostics: {
      signatureVisibility: "sourceSignatures are private simulation/developer diagnostics, not analyst evidence",
      limitations: EXTENDED_LIMITATIONS, association: "controlled single-target conditional angular-statistic experiment",
      illumination: "fixed total power, angular gain 2pi/window; averaged internal scan",
      sourceSignatures: [
        { kind: "passive-target", luminosity: source.brightness },
        ...sensors.filter(sensor => sensor.enabled && sensor.mode === "active").map(sensor => ({
          kind: "direct-active-emitter", sensorId: sensor.id, luminosity: sensor.illuminationPower,
          width: sensor.width, start: sensor.start, end: sensor.end, associatedAsTarget: false })),
        ...(deceiver.mode === "jam" ? [{ kind: "direct-jammer", luminosity: deceiver.power,
          width: deceiver.width, start: deceiver.start, end: deceiver.end, associatedAsTarget: false }] : []),
      ],
      detections: returns.length, empties: exposures.length - returns.length,
    } });
  }

  function normalLogCDF(value) {
    if (value < -8) {
      const t = -value;
      const u = 1 / (t * t);
      return -0.5 * t * t - Math.log(t) - 0.5 * Math.log(TAU) +
        Math.log(1 - u + 3 * u * u - 15 * u ** 3 + 105 * u ** 4);
    }
    const x = Math.abs(value) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t -
      0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return value >= 0 ? Math.log((1 + erf) / 2) : Math.log((1 - erf) / 2);
  }

  function normalizeAnalyst(analyst, exposure) {
    if (!analyst || !["honest", "assume"].includes(analyst.mode)) {
      throw new Error("Analyst must explicitly choose mode honest or assume.");
    }
    const raw = analyst.source ?? analyst;
    positive(raw.brightness, "Assumed brightness", true);
    positive(raw.reflectivity, "Assumed reflectivity", true);
    if (analyst.mode === "assume" && !analyst.deceiver) throw new Error("Assume mode requires an explicit deceiver branch.");
    const source = { brightness: raw.brightness, reflectivity: raw.reflectivity,
      start: raw.start ?? analyst.sourceStart ?? 0, end: raw.end ?? analyst.sourceEnd ?? exposure.horizon };
    assertFinite(source.start, "Assumed source start");
    assertFinite(source.end, "Assumed source end");
    if (source.start < 0 || source.end < source.start) throw new Error("Invalid assumed source interval.");
    const model = { prior: "uniform mass on supplied finite-bank entries",
      branch: analyst.mode, c: analyst.c ?? exposure.c, maxSpeed: analyst.maxSpeed ?? exposure.maxSpeed,
      distanceFloor: analyst.distanceFloor ?? exposure.distanceFloor, source,
      deceiver: normalizeDeceiver(analyst.mode === "honest" ? { mode: "none" } : analyst.deceiver, exposure.horizon) };
    positive(model.c, "Assumed light speed");
    positive(model.maxSpeed, "Assumed speed bound");
    if (model.maxSpeed >= model.c) throw new Error("Assumed speed must be below c.");
    positive(model.distanceFloor, "Assumed distance floor");
    return immutable(model);
  }

  function* extendedCacheSteps(bank, exposures, analyst, previousCache, chunkSize) {
    const started = Date.now();
    if (!Array.isArray(exposures)) throw new Error("Extended exposures must be an array.");
    const metadata = exposures[0] ?? { ...DEFAULTS, distanceFloor: 10, illuminators: DEFAULT_SENSORS };
    const model = normalizeAnalyst(analyst, metadata);
    if (!bank || !Number.isSafeInteger(bank.count) || bank.count <= 0) {
      throw new Error("Bank must contain at least one trajectory.");
    }
    for (const key of ["x", "y", "vx", "vy"]) {
      if (!bank[key] || bank[key].length !== bank.count) throw new Error(`Invalid bank ${key} array.`);
    }
    const reusable = previousCache?.extended && previousCache.bank === bank &&
      previousCache.exposures === exposures && previousCache.c === model.c &&
      previousCache.assumptions.distanceFloor === model.distanceFloor &&
      Object.isFrozen(exposures) && exposures.every(Object.isFrozen);
    const geometryCache = reusable ? previousCache.geometryCache : new Map();
    const retardationA = new Float64Array(bank.count);
    let workDone = 0;
    const workTotal = bank.count * (1 + exposures.length * (reusable ? 1 : 2));
    for (let i = 0; i < bank.count; i++) {
      for (const key of ["x", "y", "vx", "vy"]) assertFinite(bank[key][i], `Bank ${key}`);
      const speed = Math.hypot(bank.vx[i], bank.vy[i]);
      if (speed > model.maxSpeed || speed >= model.c) throw new Error("Bank trajectory violates the known sub-light speed bound.");
      retardationA[i] = ((model.c - speed) / model.c) * (1 + speed / model.c);
      workDone++;
      if ((i + 1) % chunkSize === 0 || i === bank.count - 1) yield workDone / workTotal;
    }
    const streams = new Map(metadata.illuminators.map(sensor => [sensor.id, []]));
    const ids = new Set();
    let bytes = 0;
    let geometryBytes = 0;
    for (const exposure of [...exposures].sort((a, b) => a.availableAt - b.availableAt || a.id.localeCompare(b.id))) {
      if (ids.has(exposure.id)) throw new Error("Duplicate exposure ID.");
      ids.add(exposure.id);
      for (const key of ["receivedAt", "availableAt", "exposureStart", "exposureEnd", "noise", "threshold"]) {
        assertFinite(exposure[key], `Exposure ${key}`);
      }
      if (exposure.availableAt < exposure.receivedAt || exposure.noise <= 0 ||
          exposure.exposureEnd !== exposure.receivedAt || exposure.exposureStart >= exposure.exposureEnd ||
          !Number.isInteger(exposure.quadrature) || exposure.quadrature < 1 || exposure.quadrature > 9) {
        throw new Error("Invalid extended exposure timing/noise.");
      }
      const detected = exposure.registeredReturn !== null;
      if (detected ? (!Number.isFinite(exposure.measuredZ) || exposure.measuredZ < exposure.threshold) :
          exposure.measuredZ !== null) throw new Error("Return does not match censored threshold trial.");
      if (detected) {
        assertFinite(exposure.registeredReturn.bearing, "Return bearing");
        positive(exposure.registeredReturn.sigma, "Return sigma");
      }
      const stream = streams.get(exposure.sensorId);
      if (!stream) throw new Error("Unknown exposure sensor.");
      const receiver = exposure.instrument;
      const activeEmitters = exposure.illuminators.filter(emitter => emitter.enabled && emitter.mode === "active");
      const times = new Float64Array(exposure.quadrature);
      const headings = new Float64Array(exposure.quadrature);
      for (let q = 0; q < exposure.quadrature; q++) {
        times[q] = exposure.exposureStart + (q + 0.5) *
          (exposure.exposureEnd - exposure.exposureStart) / exposure.quadrature;
        headings[q] = pointing(receiver, receiver.x, receiver.y, times[q]);
      }
      let geometry = geometryCache.get(exposure.id);
      if (!geometry) {
        const size = bank.count * exposure.quadrature;
        geometry = { te: new Float64Array(size), bearing: new Float64Array(size),
          rangeSquared: new Float64Array(size), illumination: new Float64Array(size) };
        for (let i = 0; i < bank.count; i++) {
          for (let q = 0; q < exposure.quadrature; q++) {
            const te = times[q] - lightTime(bank.x[i], bank.y[i], bank.vx[i], bank.vy[i],
              receiver.x, receiver.y, times[q], model.c, retardationA[i]);
            const x = bank.x[i] + bank.vx[i] * te;
            const y = bank.y[i] + bank.vy[i] * te;
            const dx = x - receiver.x;
            const dy = y - receiver.y;
            assertFinite(te, "Computed candidate emission time");
            assertFinite(dx, "Computed candidate ray x");
            assertFinite(dy, "Computed candidate ray y");
            let illumination = 0;
            for (const emitter of activeEmitters) {
              const ox = x - emitter.x;
              const oy = y - emitter.y;
              const transmittedAt = te - Math.hypot(ox, oy) / model.c;
              if (!alive(emitter, transmittedAt) ||
                  !inArc(Math.atan2(oy, ox), pointing(emitter, emitter.x, emitter.y, transmittedAt), emitter.width)) continue;
              illumination += emitter.illuminationPower * TAU / emitter.width /
                Math.max(model.distanceFloor ** 2, ox * ox + oy * oy);
            }
            const j = i * exposure.quadrature + q;
            geometry.te[j] = te;
            geometry.bearing[j] = Math.atan2(dy, dx);
            geometry.rangeSquared[j] = Math.max(model.distanceFloor ** 2, dx * dx + dy * dy);
            geometry.illumination[j] = illumination;
          }
          workDone++;
          if ((i + 1) % chunkSize === 0 || i === bank.count - 1) yield workDone / workTotal;
        }
        geometryCache.set(exposure.id, geometry);
      }
      geometryBytes += Object.values(geometry).reduce((sum, array) => sum + array.byteLength, 0);
      const previous = stream.length ? stream[stream.length - 1].likelihood : null;
      const likelihood = new Float64Array(bank.count);
      const integrationScale = Math.sqrt((exposure.exposureEnd - exposure.exposureStart) *
        Math.min(1, receiver.intrinsicWidth / receiver.width)) / (exposure.quadrature * exposure.noise);
      const source = model.source;
      const deceiver = model.deceiver;
      const transforms = deceiver.mode === "conceal" || deceiver.mode === "displace";
      const angleModel = detected ? angularModel(bearingSigma(receiver, exposure.measuredZ)) : null;
      const angleNormalization = detected ? -angleModel.uniform - Math.log(TAU) : 0;
      for (let i = 0; i < bank.count; i++) {
        let power = 0;
        let bx = 0;
        let by = 0;
        for (let q = 0; q < exposure.quadrature; q++) {
          const j = i * exposure.quadrature + q;
          const te = geometry.te[j];
          if (!alive(source, te)) continue;
          let bearing = geometry.bearing[j];
          let attenuation = 1;
          if (transforms && alive(deceiver, te)) {
            const x = deceiver.orientation === "track" ? bank.x[i] + bank.vx[i] * te : 0;
            const y = deceiver.orientation === "track" ? bank.y[i] + bank.vy[i] * te : 0;
            if (inArc(principalAngle(bearing + Math.PI), pointing(deceiver, x, y, te), deceiver.width)) {
              if (deceiver.mode === "conceal") attenuation = deceiver.attenuation;
              else bearing = principalAngle(bearing + deceiver.bias);
            }
          }
          if (!inArc(bearing, headings[q], receiver.width)) continue;
          const rayPower = attenuation * (source.brightness + source.reflectivity * geometry.illumination[j]) /
            geometry.rangeSquared[j];
          power += rayPower;
          if (detected) {
            bx += rayPower * Math.cos(bearing);
            by += rayPower * Math.sin(bearing);
          }
        }
        const mean = power * integrationScale;
        assertFinite(mean, "Computed signal statistic");
        let logLikelihood;
        if (detected) {
          const w = 1 - 1 / (1 + mean ** 2);
          let angleLog = -Math.log(TAU);
          if (w > 0) {
            const error = principalAngle(exposure.registeredReturn.bearing - Math.atan2(by, bx));
            const a = Math.log(w) + angleModel.logLikelihood(error) + angleNormalization;
            const b = Math.log1p(-w) - Math.log(TAU);
            const peak = Math.max(a, b);
            angleLog = peak + Math.log(Math.exp(a - peak) + Math.exp(b - peak));
          }
          logLikelihood = -0.5 * (exposure.measuredZ - mean) ** 2 - 0.5 * Math.log(TAU) + angleLog;
        } else logLikelihood = normalLogCDF(exposure.threshold - mean);
        likelihood[i] = (previous ? previous[i] : 0) + logLikelihood;
        workDone++;
        if ((i + 1) % chunkSize === 0 || i === bank.count - 1) yield workDone / workTotal;
      }
      stream.push(Object.freeze({ observation: exposure, count: stream.length + 1, likelihood }));
      bytes += likelihood.byteLength;
    }
    for (const [id, stream] of streams) streams.set(id, Object.freeze(stream));
    const ms = Date.now() - started;
    return { bank, streams, c: model.c, bytes, saturated: 0, extended: true, exposures,
      geometryCache, assumptions: model, limitations: EXTENDED_LIMITATIONS,
      build: { ms, geometryReused: !!reusable, geometryBytes }, buildMs: ms };
  }

  function buildExtendedCache(bank, exposures, analyst, previousCache = null) {
    const steps = extendedCacheSteps(bank, exposures, analyst, previousCache, 128);
    let next;
    do { next = steps.next(); } while (!next.done);
    return next.value;
  }

  async function buildExtendedCacheAsync(bank, exposures, analyst, previousOrOptions = null, options = {}) {
    let previousCache = previousOrOptions;
    if (previousOrOptions && !previousOrOptions.extended) {
      options = previousOrOptions;
      previousCache = options.previousCache ?? null;
    }
    const budget = options.timeBudgetMs ?? options.yieldMs ?? 8;
    const chunkSize = options.chunkSize ?? 128;
    if (!Number.isFinite(budget) || budget < 1 || budget > 16 ||
        !Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 512) {
      throw new Error("Async build requires a 1–16 ms budget and 1–512 candidate chunk size.");
    }
    const checkAbort = () => {
      if (options.signal?.aborted) {
        const error = new Error("Extended cache build aborted.");
        error.name = "AbortError";
        throw error;
      }
    };
    const clock = typeof performance !== "undefined" ? () => performance.now() : () => Date.now();
    const steps = extendedCacheSteps(bank, exposures, analyst, previousCache, chunkSize);
    let sliceStart = clock();
    let maxChunkMs = 0;
    let yieldCount = 0;
    try {
      for (;;) {
        checkAbort();
        const next = steps.next();
        const elapsed = clock() - sliceStart;
        maxChunkMs = Math.max(maxChunkMs, elapsed);
        if (next.done) {
          options.onProgress?.(1);
          checkAbort();
          Object.assign(next.value.build, { async: true, maxChunkMs, yieldCount, timeBudgetMs: budget, chunkSize });
          return next.value;
        }
        if (elapsed >= budget) {
          options.onProgress?.(next.value);
          checkAbort();
          yieldCount++;
          await new Promise(resolve => setTimeout(resolve, 0));
          sliceStart = clock();
        }
      }
    } finally {
      // Closing an abandoned generator makes partial arrays reclaimable; no partial
      // cache is returned and the previous cache is never linked to this generator.
      steps.return();
    }
  }

  function inferExtended(cache, selectedSensors, cutoff, rangeAssumption = null) {
    if (!cache?.extended) throw new Error("inferExtended needs an extended cache.");
    assertFinite(cutoff, "Knowledge cutoff");
    if (!selectedSensors || typeof selectedSensors === "string" ||
        typeof selectedSensors[Symbol.iterator] !== "function") throw new Error("Selected sensors must be iterable IDs.");
    const selected = [...new Set(selectedSensors)].sort();
    const prefixes = [];
    for (const id of selected) {
      if (!cache.streams.has(id)) throw new Error(`Unknown sensor: ${id}`);
      const prefix = latestPrefix(cache.streams.get(id), cutoff);
      if (prefix) prefixes.push(prefix);
    }
    let reference = null;
    if (rangeAssumption !== null) {
      if (typeof rangeAssumption !== "object" || !Number.isFinite(rangeAssumption.min) ||
          !Number.isFinite(rangeAssumption.max) || rangeAssumption.min < 0 ||
          rangeAssumption.max < rangeAssumption.min) throw new Error("Range assumption requires 0 <= min <= max.");
      if (!selected.includes(rangeAssumption.sensorId)) throw new Error("Range reference sensor must be included.");
      reference = prefixes.find(prefix => prefix.observation.sensorId === rangeAssumption.sensorId)?.observation;
      if (!reference) throw new Error("No delivered reference exposure.");
    }
    const { bank } = cache;
    const logWeights = new Float64Array(bank.count);
    let peak = -Infinity;
    let bestIndex = null;
    let supported = 0;
    for (let i = 0; i < bank.count; i++) {
      let value = 0;
      for (const prefix of prefixes) value += prefix.likelihood[i];
      if (reference && Number.isFinite(value)) {
        const te = retardedTime(bank.x[i], bank.y[i], bank.vx[i], bank.vy[i],
          reference.sensorX, reference.sensorY, reference.receivedAt, cache.c);
        const range = cache.c * (reference.receivedAt - te);
        const tolerance = 16 * Number.EPSILON * Math.max(1, range, rangeAssumption.max);
        if (range < rangeAssumption.min - tolerance || range > rangeAssumption.max + tolerance) value = -Infinity;
      }
      logWeights[i] = value;
      if (Number.isFinite(value)) supported++;
      if (value > peak) { peak = value; bestIndex = i; }
    }
    const weights = new Float64Array(bank.count);
    let total = 0;
    if (Number.isFinite(peak)) {
      for (let i = 0; i < bank.count; i++) {
        weights[i] = Math.exp(logWeights[i] - peak);
        total += weights[i];
      }
    }
    let squaredSum = 0;
    if (total > 0) {
      for (let i = 0; i < bank.count; i++) {
        weights[i] /= total;
        squaredSum += weights[i] ** 2;
      }
    }
    const result = { weights, prefixes, supported, bestIndex, ess: squaredSum ? 1 / squaredSum : 0,
      count: prefixes.reduce((sum, prefix) => sum + prefix.count, 0),
      error: total > 0 ? null : "No sampled trajectory supports the selected assumptions; an empty finite bank is not proof of physical impossibility." };
    let detections = 0;
    let empties = 0;
    for (const prefix of result.prefixes) {
      for (let j = 0; j < prefix.count; j++) {
        if (cache.streams.get(prefix.observation.sensorId)[j].observation.registeredReturn) detections++;
        else empties++;
      }
    }
    result.bestRms = null;
    result.bestBearingCount = detections;
    result.dataUsed = { detections, empties };
    result.warning = result.ess < 20 ?
      "Finite bank is severely depleted; concentration is numerical support, not calibrated certainty. Broaden the reversible bank or revise assumptions." : null;
    result.assumptions = cache.assumptions;
    return result;
  }

  const api = { DEFAULTS, DEFAULT_SENSORS, DEFAULT_SOURCE, wrapAngle, retardedTime,
    generateObservations, createBank, buildCache, latestPrefix, infer, project,
    weightedQuantiles, observationSummary, EXTENDED_LIMITATIONS, createExtendedScenario,
    simulateExposures, buildExtendedCache, buildExtendedCacheAsync, inferExtended };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SensorModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
