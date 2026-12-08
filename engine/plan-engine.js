// Runs the app's own PlanEngine (Swift, compiled to WebAssembly by scripts/build-plan-wasm.sh in the app repo).
// buildPlan(inputs) takes the same PlanInputs JSON the app builds in onboarding and returns its TrainingPlan JSON (plus
// predictedRaceSeconds, the app's computed prediction),
// so the website's plans are the app's plans.
//
// The engine is a WASI "reactor". It never touches files or the network, so the WASI imports below are stubs,
// apart from the clock, randomness and stdout/stderr (logged to the console).

const ENOSYS = 52;
const BADF = 8;

function wasiImports(getMemory) {
  const view = () => new DataView(getMemory().buffer);
  const bytes = () => new Uint8Array(getMemory().buffer);
  const decoder = new TextDecoder();
  const stub = () => ENOSYS;
  return new Proxy(
    {
      args_sizes_get: (argc, size) => (view().setUint32(argc, 0, true), view().setUint32(size, 0, true), 0),
      args_get: () => 0,
      environ_sizes_get: (count, size) => (view().setUint32(count, 0, true), view().setUint32(size, 0, true), 0),
      environ_get: () => 0,
      clock_res_get: (_id, out) => (view().setBigUint64(out, 1000n, true), 0),
      clock_time_get: (_id, _precision, out) => (view().setBigUint64(out, BigInt(Date.now()) * 1_000_000n, true), 0),
      random_get: (ptr, len) => (crypto.getRandomValues(bytes().subarray(ptr, ptr + len)), 0),
      fd_write: (fd, iovs, count, written) => {
        let total = 0, text = "";
        for (let i = 0; i < count; i++) {
          const p = view().getUint32(iovs + i * 8, true), n = view().getUint32(iovs + i * 8 + 4, true);
          text += decoder.decode(bytes().slice(p, p + n));
          total += n;
        }
        if (fd === 1 || fd === 2) console[fd === 2 ? "warn" : "log"]("[plan engine]", text.trimEnd());
        view().setUint32(written, total, true);
        return 0;
      },
      fd_prestat_get: () => BADF, // no preopened directories
      fd_close: () => 0,
      fd_fdstat_get: stub,
      proc_exit: (code) => { throw new Error(`plan engine exited (${code})`); },
    },
    { get: (target, name) => target[name] ?? stub },
  );
}

let enginePromise;

/** Loads the engine once. `source` is a URL (browser) or the .wasm bytes (tests). */
export function loadEngine(source) {
  enginePromise ??= (async () => {
    let memory;
    const imports = { wasi_snapshot_preview1: wasiImports(() => memory) };
    const { instance } = typeof source === "string"
      ? await WebAssembly.instantiateStreaming(fetch(source), imports)
      : await WebAssembly.instantiate(source, imports);
    memory = instance.exports.memory;
    instance.exports._initialize?.();
    return instance.exports;
  })();
  enginePromise.catch(() => { enginePromise = undefined; }); // a failed download can be retried
  return enginePromise;
}

/** Builds a plan. Throws an Error whose message is the engine's PlanError name (e.g. "tooFewRunDays"). */
export async function buildPlan(inputs, source) {
  const engine = await loadEngine(source);
  const input = new TextEncoder().encode(JSON.stringify(inputs));
  const inPtr = engine.ts_alloc(input.length);
  new Uint8Array(engine.memory.buffer, inPtr, input.length).set(input);
  const outPtr = engine.ts_build(inPtr, input.length);
  engine.ts_free(inPtr);
  const length = new DataView(engine.memory.buffer).getUint32(outPtr, true);
  const json = new TextDecoder().decode(new Uint8Array(engine.memory.buffer, outPtr + 4, length));
  engine.ts_free(outPtr);
  const result = JSON.parse(json);
  if (result.error) throw new Error(result.error);
  return { ...result.plan, predictedRaceSeconds: result.predictedRaceSeconds };
}
