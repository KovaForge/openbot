import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type GitHubPostAs, isGitHubPostAs } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result, Semaphore } from "effect";
import { z } from "zod";
import { writeJsonFileAtomically } from "../backend/atomic-json-file";
import { GitHubOperationError, githubCall, githubDecode, toGitHubOperationError } from "./github-effects";
import type { SecretCipher } from "./provider-credential-store";

const githubConnectorRecordSchema = z.object({
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.number().nullable(),
  refreshToken: z.string().min(1).nullable(),
  refreshTokenExpiresAt: z.number().nullable(),
  login: z.string().min(1),
  userId: z.number(),
  avatarUrl: z.string().nullable(),
  mcpProxy: z.object({ port: z.number().int().min(1).max(65_535), secret: z.string().min(32) }).nullish(),
});

export type GitHubConnectorRecord = z.infer<typeof githubConnectorRecordSchema>;

const envelopeSchema = z.object({ version: z.literal(1), record: z.string(), accounts: z.string().optional() });

const MAX_ENVELOPE_BYTES = 256 * 1024;

const POSTING_FILE = "openbot-github-posting-v1.json";
const DEFAULT_POST_AS: GitHubPostAs = "account";

export class GitHubConnectorStore {
  readonly #path: string;
  readonly #cipher: SecretCipher;
  #records: readonly GitHubConnectorRecord[] = [];
  readonly #queue = Semaphore.makeUnsafe(1);

  constructor(path: string, cipher: SecretCipher) {
    this.#path = path;
    this.#cipher = cipher;
  }

  #postAs: GitHubPostAs = DEFAULT_POST_AS;

  readonly load = Effect.fn("GitHubConnectorStore.load")(function* (this: GitHubConnectorStore) {
    this.#records = [];
    this.#postAs = yield* githubCall(async () => {
      const postAs = JSON.parse(await readFile(this.#postingPath(), "utf8"))?.postAs;
      return isGitHubPostAs(postAs) ? postAs : DEFAULT_POST_AS;
    }).pipe(Effect.orElseSucceed(() => DEFAULT_POST_AS));
    const result = yield* this.#readEffect().pipe(Effect.result);
    if (Result.isFailure(result)) {
      const error = result.failure.cause;
      return error instanceof Error ? error : new Error(sourceText("error.connector.githubFileUnreadable"));
    }
    this.#records = result.success;
    return null;
  });

  postAs(): GitHubPostAs {
    return this.#postAs;
  }

  /** A separate file, so the choice stays when the user disconnects and connects again. */
  readonly writePostAs = Effect.fn("GitHubConnectorStore.writePostAs")(
    function* (this: GitHubConnectorStore, postAs: GitHubPostAs) {
      yield* writeJsonFileAtomically(this.#postingPath(), { version: 1, postAs }, { createDirectory: true }).pipe(
        toGitHubOperationError,
      );
      this.#postAs = postAs;
    },
    (operation) => this.#queue.withPermit(operation).pipe(Effect.uninterruptible),
  );

  #postingPath(): string {
    return join(dirname(this.#path), POSTING_FILE);
  }

  read(): readonly GitHubConnectorRecord[] {
    return this.#records;
  }

  readonly write = Effect.fn("GitHubConnectorStore.write")(
    function* (this: GitHubConnectorStore, records: readonly GitHubConnectorRecord[]) {
      const [first, ...others] = records;
      if (!first) {
        yield* githubCall(() => rm(this.#path, { force: true }));
        this.#records = [];
        return;
      }
      const encrypted = yield* githubDecode(() => this.#encrypt(first));
      const accounts = others.length ? yield* githubDecode(() => this.#encrypt(others)) : undefined;
      yield* writeJsonFileAtomically(
        this.#path,
        { version: 1, record: encrypted, ...(accounts ? { accounts } : {}) },
        { createDirectory: true },
      ).pipe(toGitHubOperationError);
      this.#records = records;
    },
    (operation) => this.#queue.withPermit(operation).pipe(Effect.uninterruptible),
  );

  readonly clear = Effect.fn("GitHubConnectorStore.clear")(
    function* (this: GitHubConnectorStore) {
      yield* githubCall(() => rm(this.#path, { force: true }));
      this.#records = [];
    },
    (operation) => this.#queue.withPermit(operation).pipe(Effect.uninterruptible),
  );

  #encrypt(value: unknown): string {
    return this.#cipher.encrypt(JSON.stringify(value)).toString("base64");
  }

  #decrypt(value: string): unknown {
    return JSON.parse(this.#cipher.decrypt(Buffer.from(value, "base64")));
  }

  #decryptOrNull(value: string): unknown {
    try {
      return this.#decrypt(value);
    } catch {
      return null;
    }
  }

  #readOtherAccounts(value: string): GitHubConnectorRecord[] {
    const decrypted = this.#decryptOrNull(value);
    if (!Array.isArray(decrypted)) return [];
    return decrypted.flatMap((item) => {
      const record = githubConnectorRecordSchema.safeParse(item);
      return record.success ? [record.data] : [];
    });
  }

  readonly #readEffect = Effect.fn("GitHubConnectorStore.read")(function* (
    this: GitHubConnectorStore,
  ): Effect.fn.Return<readonly GitHubConnectorRecord[], GitHubOperationError> {
    const result = yield* githubCall(() => readFile(this.#path, "utf8")).pipe(Effect.result);
    if (Result.isFailure(result)) {
      const error = result.failure.cause;
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      return yield* result.failure;
    }
    const source = result.success;
    if (source.length > MAX_ENVELOPE_BYTES)
      return yield* new GitHubOperationError({ cause: new Error(sourceText("error.connector.githubFileTooLarge")) });
    return yield* githubDecode(() => {
      const envelope = envelopeSchema.parse(JSON.parse(source));
      const first = githubConnectorRecordSchema.parse(this.#decrypt(envelope.record));
      const others = envelope.accounts ? this.#readOtherAccounts(envelope.accounts) : [];
      return [first, ...others.filter((record) => record.userId !== first.userId)];
    }).pipe(
      Effect.mapError(
        () => new GitHubOperationError({ cause: new Error(sourceText("error.connector.githubFileUnreadable")) }),
      ),
    );
  });
}
