import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { execFile, type ExecFileOptions } from "node:child_process";
import { promisify } from "node:util";
import type { SpeechAction, SpeechModel, SpeechSettings } from "@tuki/client/shared/platform";
import { wave } from "./audio.ts";
import {
  speechEngine,
  unsupported,
  type SpeechChild,
  type SpeechProcess,
  glossary,
  type SpeechHints,
} from "./speech-engine.ts";

const runtime = {
  file: "whisper-b5907.zip",
  size: 9168428,
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
  hash: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
};
// NVIDIA Open Model License https://huggingface.co/nvidia/parakeet-unified-en-0.6b
// Download only with consent. Verify the archive, and the extracted files on every load.
const parakeet = {
  directory: "sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming",
  size: 501350460,
  hash: "99f63605b3a85a54c250c0869670a687b7d6598a47bf2421515e1f839a76e150",
  files: [
    [
      "decoder.int8.onnx",
      7257753,
      "a5e223392c90e75f8144cdb5eb95af7625db389e39edef2bd1a9c872b3298fe6",
    ],
    [
      "encoder.int8.onnx",
      654040552,
      "6716910b7a0833997fec7a410494c995d70124001a0e9b66d6370d6aced577e0",
    ],
    [
      "joiner.int8.onnx",
      1735860,
      "869f43f7d24595c55581ad3bf249a935fb8a71389fbdaa7504b9f46f93140f8a",
    ],
    ["tokens.txt", 8952, "dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff"],
  ],
} as const;
// The client no longer offers Base and Small. Keep them working where they are installed.
const whisper = [
  {
    id: "base",
    name: "Whisper Base",
    size: 147951465,
    hash: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
  },
  {
    id: "small",
    name: "Whisper Small",
    size: 487601967,
    hash: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
  },
  {
    id: "large-v3-turbo-q5_0",
    name: "Whisper Large v3 Turbo · Q5",
    size: 574041195,
    hash: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  },
] as const;
const models = [
  { id: "parakeet", name: "Parakeet Unified English 0.6B", size: parakeet.size },
  ...whisper,
] as const;
const languages = [
  "auto",
  "he",
  "en",
  "ar",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "ru",
  "uk",
  "zh",
  "ja",
  "ko",
  "hi",
];
const execute = promisify(execFile);
// Windows keeps the files of a stopped program locked until it exits.
export async function run(program: string, args: string[], options: ExecFileOptions) {
  const job = execute(program, args, { ...options, encoding: "utf8" });
  try {
    return await job;
  } finally {
    const { child } = job;
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  }
}
// More threads than this slow Whisper down on a busy computer.
const threads = String(Math.min(8, Math.ceil(availableParallelism() / 2)));
const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
type Download = NonNullable<SpeechSettings["download"]> & { controller: AbortController };

async function valid(path: string, hash: string, signal: AbortSignal) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024, signal }))
    digest.update(chunk);
  return digest.digest("hex") === hash;
}

export async function downloadSpeechFile(
  path: string,
  asset: { url: string; size: number; hash: string },
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const temp = path + "." + randomUUID() + ".part";
  signal.throwIfAborted();
  signal = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]);
  const response = await fetch(asset.url, { signal });
  if (!response.ok || !response.body)
    throw new Error("Download failed. Check your connection and retry.");
  let bytes = 0;
  const hash = createHash("sha256");
  // An oversized first chunk can fail the pipeline before the file exists.
  // Only a successful exclusive open gives us a file to clean up.
  const output = createWriteStream(temp, { flags: "wx" });
  try {
    await once(output, "open");
  } catch (error) {
    await response.body.cancel().catch(() => {});
    throw error;
  }
  try {
    await pipeline(
      response.body,
      async function* (source) {
        signal.throwIfAborted();
        for await (const chunk of source) {
          bytes += chunk.byteLength;
          if (bytes > asset.size) throw new Error("Unexpected file size.");
          hash.update(chunk);
          progress(bytes);
          yield chunk;
        }
      },
      output,
      { signal },
    );
    if (bytes !== asset.size || hash.digest("hex") !== asset.hash)
      throw new Error("Download verification failed. Retry the installation.");
    signal.throwIfAborted();
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

type SpeechRequest = SpeechSettings & { words?: readonly string[] };
const weightsFile = (root: string, id: SpeechModel) => join(root, "ggml-" + id + ".bin");

// The program reads its arguments in the Windows code page, which garbles other alphabets.
export function promptArguments(words: readonly string[] = []) {
  const names = words.filter((word) => /^[ -~]+$/.test(word));
  return names.length ? ["--prompt", glossary(names)] : [];
}

async function transcribeOnProcessor(
  root: string,
  id: SpeechModel,
  dir: string,
  samples: Float32Array,
  { language = "auto", words }: SpeechHints,
  signal: AbortSignal,
) {
  const archive = join(root, runtime.file);
  const weights = weightsFile(root, id);
  const { hash } = whisper.find((m) => m.id === id)!;
  if (!(await valid(archive, runtime.hash, signal)) || !(await valid(weights, hash, signal)))
    throw new Error("Reinstall the speech model.");
  const options = { cwd: dir, windowsHide: true, signal, timeout: 120000 };
  await writeFile(join(dir, "speech.wav"), wave(samples));
  await run(tar, ["-xf", archive], options);
  const { stdout } = await run(
    join(dir, "Release", "whisper-cli.exe"),
    ["-m", weights, "-l", language, "-t", threads, "-np", "-nt", "-f", "speech.wav"].concat(
      promptArguments(words),
    ),
    options,
  );
  return stdout.trim();
}

export function speechModels(
  root: string,
  launch: (config: Omit<SpeechProcess, "engine">) => SpeechChild,
  onProcessor = transcribeOnProcessor,
) {
  const config = join(root, "settings.json");
  const archive = join(root, runtime.file);
  const file = (id: SpeechModel) => weightsFile(root, id);
  const english = join(root, "parakeet");
  // Whisper takes many seconds on the processor and less than one on a graphics card.
  // The addon only opens the first device. A laptop often lists built-in graphics before
  // its card, so look at the second device too, then stop looking.
  let graphics: number | undefined = 0;
  const engine = speechEngine((id: SpeechModel) => {
    if (id === "parakeet")
      return launch({ kind: "parakeet", model: english, files: parakeet.files });
    const { size, hash } = whisper.find((m) => m.id === id)!;
    const child = launch({
      kind: "whisper",
      model: root,
      files: [["ggml-" + id + ".bin", size, hash]],
      graphics,
    });
    child.once("exit", (code) => {
      if (code !== unsupported) return;
      graphics = graphics === 0 ? 1 : undefined;
      if (graphics) setImmediate(() => engine.load(id));
    });
    return child;
  });
  let pending: Download | undefined;
  let changing = false;
  async function read(): Promise<SpeechSettings> {
    const saved = await readFile(config, "utf8")
      .then((text) => JSON.parse(text))
      .catch(() => null);
    const program = await stat(archive).catch(() => null);
    const englishReady = (
      await Promise.all(
        parakeet.files.map(
          async ([name, size]) =>
            (await stat(join(english, name)).catch(() => null))?.size === size,
        ),
      )
    ).every(Boolean);
    const selected =
      saved?.selected === "windows"
        ? "windows"
        : (models.find((m) => m.id === saved?.selected)?.id ??
          (englishReady ? "parakeet" : undefined));
    return {
      needsSetup: !selected,
      selected: selected ?? "windows",
      language: languages.includes(saved?.language) ? saved.language : "auto",
      models: await Promise.all(
        models.map(async ({ id, name, size }) => ({
          id,
          name,
          // Whisper also needs its program, once.
          size: id === "parakeet" || program ? size : size + runtime.size,
          installed:
            id === "parakeet"
              ? englishReady
              : program?.size === runtime.size &&
                (await stat(file(id)).catch(() => null))?.size === size,
        })),
      ),
      download: pending && {
        id: pending.id,
        percent: pending.percent,
        installing: pending.installing,
      },
    };
  }
  function cancel() {
    pending?.controller.abort();
  }
  async function installEnglish(job: Download) {
    const signal = job.controller.signal;
    const stage = await mkdtemp(join(root, "install-"));
    const ready = join(stage, "ready");
    try {
      await mkdir(ready);
      const download = join(stage, parakeet.directory);
      const url =
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/" +
        parakeet.directory +
        ".tar.bz2";
      await downloadSpeechFile(download, { ...parakeet, url }, signal, (bytes) => {
        job.percent = Math.floor((bytes * 100) / parakeet.size);
      });
      job.installing = true;
      const entries = parakeet.files.map(([name]) => parakeet.directory + "/" + name);
      await run(tar, ["-xf", download, "--strip-components", "1", ...entries], {
        cwd: ready,
        windowsHide: true,
        signal,
        timeout: 300000,
      });
      await engine.unload();
      signal.throwIfAborted();
      // Only replace a previous installation after the verified archive unpacks successfully.
      const old = join(stage, "previous");
      if (await stat(english).catch(() => null)) await rename(english, old);
      try {
        await rename(ready, english);
      } catch (error) {
        if (await stat(old).catch(() => null)) await rename(old, english);
        throw error;
      }
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  async function settings(action?: SpeechAction) {
    if (!action) return read();
    if (action.type === "cancel") {
      cancel();
      return read();
    }
    if (action.type === "unload") {
      await engine.unload();
      return read();
    }
    if (changing) throw new Error("Finish the current model change first.");
    changing = true;
    try {
      // Claim the download before the first asynchronous read so immediate cancellation wins.
      const model = "id" in action ? models.find((m) => m.id === action.id) : undefined;
      if (action.type === "install") {
        if (!model) throw new Error("Unknown speech model.");
        pending = { id: model.id, percent: 0, controller: new AbortController() };
      }
      const state = await read();
      pending?.controller.signal.throwIfAborted();
      await mkdir(root, { recursive: true });
      if (action.type === "language") {
        if (!languages.includes(action.language)) throw new Error("Unknown language.");
        state.language = action.language;
      } else if (action.type === "select" && action.id === "windows") state.selected = "windows";
      else {
        if (!model) throw new Error("Unknown speech model.");
        const { id } = model;
        if (action.type === "install" && pending) {
          const job = pending;
          const signal = job.controller.signal;
          if (model.id === "parakeet") await installEnglish(job);
          else {
            const extra = (await valid(archive, runtime.hash, signal).catch(() => false))
              ? 0
              : runtime.size;
            if (extra)
              await downloadSpeechFile(archive, runtime, signal, (bytes) => {
                job.percent = Math.floor((bytes * 100) / (extra + model.size));
              });
            const url =
              "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-" + id + ".bin";
            await downloadSpeechFile(file(id), { ...model, url }, signal, (bytes) => {
              job.percent = Math.floor(((bytes + extra) * 100) / (extra + model.size));
            });
          }
          state.selected = id;
        } else if (action.type === "remove") {
          if (state.selected === id)
            throw new Error("Select another recognizer before removing this model.");
          await engine.unload();
          const path = id === "parakeet" ? english : file(id);
          await rm(path, { recursive: true, force: true, maxRetries: 3 });
          if (!state.models.some((m) => m.installed && m.id !== id && m.id !== "parakeet"))
            await rm(archive, { force: true });
        } else if (action.type === "select" && state.models.some((m) => m.id === id && m.installed))
          state.selected = id;
        else throw new Error("Install the model first.");
      }
      await writeFile(
        config + ".tmp",
        JSON.stringify({
          selected:
            state.needsSetup && action.type !== "install" && action.type !== "select"
              ? undefined
              : state.selected,
          language: state.language,
        }),
      );
      await rename(config + ".tmp", config);
      // The next recording loads the selected model.
      if (action.type !== "language") await engine.unload();
    } finally {
      pending = undefined;
      changing = false;
    }
    return read();
  }
  // Undefined until the model is loaded. The recording goes on without a preview.
  function preview(request: SpeechRequest, samples: Float32Array, signal: AbortSignal) {
    const { selected, language, words } = request;
    if (selected === "windows" || !engine.ready(selected)) return;
    return engine.transcribe(selected, samples, signal, { language, words });
  }
  async function transcribe(
    dir: string,
    samples: Float32Array,
    { selected, language, words }: SpeechRequest,
    signal: AbortSignal,
  ) {
    const model = models.find((m) => m.id === selected);
    if (!model) throw new Error("Choose an installed recognizer first.");
    const { id } = model;
    const hints = { language, words };
    if (id === "parakeet") return engine.transcribe(id, samples, signal, hints);
    const done = new AbortController();
    const active = AbortSignal.any([signal, done.signal]);
    const card =
      graphics !== undefined ? engine.transcribe(id, samples, active, hints) : Promise.reject();
    const ready = engine.ready(id) && card.catch(() => undefined);
    // Preparing the card can take most of a minute. Until then the first result wins, and
    // a driver failure never loses the recording.
    let processor: Promise<string> | undefined;
    try {
      const text = await ready;
      if (typeof text === "string") return text;
      signal.throwIfAborted();
      processor = onProcessor(root, id, dir, samples, hints, active);
      return await Promise.any([card, processor]);
    } finally {
      done.abort();
      await processor?.catch(() => {});
    }
  }
  // Start loading while the user is still speaking.
  function prepare({ selected }: SpeechSettings) {
    if (selected === "parakeet" || (selected !== "windows" && graphics !== undefined))
      engine.load(selected);
  }
  return { settings, cancel, prepare, preview, transcribe, unload: engine.unload };
}
