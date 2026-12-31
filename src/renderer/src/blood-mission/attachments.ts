import type { BloodMissionApi } from "@openbot/contracts/blood-chat";
import type { DraftAttachment } from "@openbot/contracts/ipc";
import { appendVoiceTranscript, recordingToWav } from "@openbot/ui/voice-recording";
import { el, required } from "./dom";
import { icon } from "./icons";

/** Files waiting to be sent, kept for each conversation until they are sent or removed. */
export function createAttachmentTray(api: BloodMissionApi, key: () => string, say: (text: string) => void) {
  const waiting = new Map<string, DraftAttachment[]>();
  const tray = required<HTMLElement>("[data-files]");

  function render(): void {
    const files = waiting.get(key()) ?? [];
    tray.hidden = files.length === 0;
    tray.replaceChildren(
      ...files.map((file) => {
        const remove = el("button", { type: "button", "aria-label": `Remove ${file.name}` }, icon("x"));
        remove.addEventListener("click", () => {
          waiting.set(
            key(),
            files.filter((item) => item.id !== file.id),
          );
          render();
          void api.discardAttachment(file.id).catch(() => undefined);
        });
        return el("span", { class: "file" }, icon("paperclip"), file.name, remove);
      }),
    );
  }

  function add(target: string, read: Promise<DraftAttachment[]>): void {
    read.then(
      (files) => {
        waiting.set(target, [...(waiting.get(target) ?? []), ...files]);
        render();
      },
      () => say("The file could not be attached."),
    );
  }

  function importFiles(files: FileList | undefined): boolean {
    if (!files?.length) return false;
    add(
      key(),
      Promise.all(
        [...files].map(async (file) => ({
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      ).then(api.importAttachments),
    );
    return true;
  }

  const chat = required<HTMLElement>(".chat");
  chat.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  chat.addEventListener("drop", (event) => {
    if (importFiles(event.dataTransfer?.files)) event.preventDefault();
  });
  required("textarea").addEventListener("paste", (event) => {
    if (event instanceof ClipboardEvent && importFiles(event.clipboardData?.files)) event.preventDefault();
  });
  const attach = required<HTMLButtonElement>("[data-attach]");
  attach.append(icon("paperclip"));
  attach.addEventListener("click", () => add(key(), api.chooseAttachments()));

  return {
    render,
    take(): string[] {
      const files = waiting.get(key()) ?? [];
      waiting.delete(key());
      render();
      return files.map((file) => file.id);
    },
  };
}

/** Press to record, press again to turn the speech into text in the message box. */
export function createDictation(api: BloodMissionApi, draftKey: () => string, say: (text: string) => void): void {
  const button = required<HTMLButtonElement>("[data-mic]");
  const textarea = required<HTMLTextAreaElement>("textarea");
  let recorder: MediaRecorder | null = null;
  let starting = false;
  button.append(icon("mic"));

  async function record(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const chunks: Blob[] = [];
    const key = draftKey();
    const active = new MediaRecorder(stream);
    recorder = active;
    active.addEventListener("dataavailable", (event) => chunks.push(event.data));
    active.addEventListener("stop", () => {
      for (const track of stream.getTracks()) track.stop();
      recorder = null;
      button.setAttribute("aria-pressed", "false");
      say("Turning speech into text");
      recordingToWav(new Blob(chunks, { type: active.mimeType }))
        .then(api.transcribe)
        .then(
          (text) => {
            say("");
            // The words belong to the conversation the recording started in.
            if (draftKey() !== key) {
              localStorage.setItem(key, appendVoiceTranscript(localStorage.getItem(key) ?? "", text));
              return;
            }
            textarea.value = appendVoiceTranscript(textarea.value, text);
            textarea.dispatchEvent(new Event("input"));
            textarea.focus();
          },
          () => say("The recording could not be turned into text. Check the voice settings in OpenBot."),
        );
    });
    active.start();
    button.setAttribute("aria-pressed", "true");
    say("Listening. Press the microphone again to finish.");
  }

  button.addEventListener("click", () => {
    if (recorder) {
      recorder.stop();
      return;
    }
    if (starting) return;
    starting = true;
    record()
      .catch(() => say("The microphone could not be opened."))
      .finally(() => {
        starting = false;
      });
  });
}
