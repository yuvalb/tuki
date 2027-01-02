import type { PromptImage, ThreadAction } from "@tuki/protocol";

const chunkSize = 1024 * 1024;
export const maxFileSize = 512 * chunkSize;
export const inlineLimit = 9 * chunkSize;
export class PastedText extends File {
  constructor(text: string) {
    super([text], "Pasted text.txt", { type: "text/plain" });
  }
}

const nativeMedia = (file: File) =>
  /^(image\/(png|jpeg|gif|webp)|video\/(mp4|webm)|audio\/(mpeg|wav|webm|ogg|mp4))$/.test(file.type);

function readAttachment(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const url = reader.result;
      if (typeof url === "string") resolve(url.slice(url.indexOf(",") + 1));
      else reject(new Error("Could not read the attachment. Choose the file again."));
    };
    reader.readAsDataURL(file);
  });
}

// A single acknowledged chunk in flight bounds both memory and queued socket
// writes. A new attempt gets a fresh handle, never a replayed final action.
export async function uploadFiles(
  files: File[],
  send: (
    action: Extract<ThreadAction, { type: "uploadChunk" | "cancelUpload" }>,
  ) => Promise<unknown>,
  finish: (images: PromptImage[]) => Promise<boolean>,
  progress: (file: File, percent: number) => void,
  signal: AbortSignal,
  inlineBytes: number,
  requestId?: string,
) {
  const handles: string[] = [];
  const images: PromptImage[] = [];
  let committed = false;
  try {
    for (const file of files) {
      signal.throwIfAborted();
      const name = file.name.split(/[\\/]/).at(-1)?.trim() || "attachment";
      if (
        !requestId &&
        (nativeMedia(file) || file instanceof PastedText) &&
        file.size <= inlineBytes
      ) {
        inlineBytes -= file.size;
        images.push({ name, mimeType: file.type, data: await readAttachment(file) });
        progress(file, 100);
        continue;
      }
      const uploadId = crypto.randomUUID();
      handles.push(uploadId);
      for (let offset = 0; offset < file.size || offset === 0; offset += chunkSize) {
        signal.throwIfAborted();
        const end = Math.min(file.size, offset + chunkSize);
        const data = await readAttachment(file.size <= chunkSize ? file : file.slice(offset, end));
        signal.throwIfAborted();
        await send({
          type: "uploadChunk",
          uploadId,
          name,
          size: file.size,
          offset,
          data,
          requestId,
        });
        progress(file, file.size ? Math.floor((end / file.size) * 100) : 100);
      }
      images.push({
        name,
        mimeType: file.type || "application/octet-stream",
        data: "",
        stored: { id: uploadId, size: file.size },
      });
    }
    signal.throwIfAborted();
    committed = await finish(images);
    return committed;
  } finally {
    if (!committed)
      for (const uploadId of handles)
        await send({ type: "cancelUpload", uploadId }).catch(() => {});
  }
}
