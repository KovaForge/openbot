import type { ServerCompatibility, ServerConnectionIssue, ServerSummary } from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";
import {
  checkingCompatibility,
  classifyConnectFailure,
  classifyRemoteConnectionError,
  classifyTransportError,
  DAMAGED_LOCAL_DATABASE_REFERENCE,
  hostUnreachable,
  type RemoteConnectionOutcome,
  type RemoteServerConnectionStatus,
} from "./remote-server-connection-status";

const logger = createOpenBotLogger("remote-connections");

export interface RemoteServerConnectionsOptions {
  appVersion: string | null;
  onChanged: () => void;
  onReconnectSuspended: (serverId: string) => void;
  hasOpenEventSocket?: (serverId: string) => boolean;
  onOpenSocketNetworkError?: (serverId: string) => void;
}

type MutableStatus = Omit<RemoteServerConnectionStatus, "hostedSleep"> & { hostedSleep: HostedSleep };

type HostedSleep = NonNullable<ServerSummary["hostedSleep"]> | null;

export class RemoteServerConnections {
  readonly #appVersion: string | null;
  readonly #onChanged: () => void;
  readonly #onReconnectSuspended: (serverId: string) => void;
  readonly #hasOpenEventSocket: (serverId: string) => boolean;
  readonly #onOpenSocketNetworkError: (serverId: string) => void;
  readonly #statuses = new Map<string, MutableStatus>();
  readonly #connectFailureIssues = new WeakSet<ServerConnectionIssue>();

  constructor(options: RemoteServerConnectionsOptions) {
    this.#appVersion = options.appVersion;
    this.#onChanged = options.onChanged;
    this.#onReconnectSuspended = options.onReconnectSuspended;
    this.#hasOpenEventSocket = options.hasOpenEventSocket ?? (() => false);
    this.#onOpenSocketNetworkError = options.onOpenSocketNetworkError ?? (() => undefined);
  }

  statusFor(serverId: string): RemoteServerConnectionStatus {
    const status = this.#statuses.get(serverId);
    return {
      state: status?.state ?? "offline",
      compatibility: status?.compatibility ?? checkingCompatibility(this.#appVersion),
      issue: status?.issue ?? null,
      connectionSequence: status?.connectionSequence ?? 0,
      capabilitiesPending: status?.capabilitiesPending ?? false,
      hostRestart: status?.hostRestart ?? null,
      hostedSleep: status?.hostedSleep ?? null,
      hostedIssue: status?.hostedIssue ?? null,
      hostedStart: status?.hostedStart ?? null,
    };
  }

  setHostedIssue(serverId: string, issue: ServerSummary["hostedIssue"]): void {
    this.#mutable(serverId).hostedIssue = issue;
  }

  setHostedStart(serverId: string, start: ServerSummary["hostedStart"]): boolean {
    const status = this.#mutable(serverId);
    if (
      status.hostedStart?.step === start?.step &&
      status.hostedStart?.startedAt === start?.startedAt &&
      status.hostedStart?.movingTo === start?.movingTo
    )
      return false;
    status.hostedStart = start;
    return true;
  }

  hostedSleepFor(serverId: string): HostedSleep {
    return this.#statuses.get(serverId)?.hostedSleep ?? null;
  }

  setHostedSleep(serverId: string, hostedSleep: HostedSleep): boolean {
    const status = this.#mutable(serverId);
    if (status.hostedSleep === hostedSleep) return false;
    status.hostedSleep = hostedSleep;
    return true;
  }

  compatibilityFor(serverId: string): ServerCompatibility | null {
    return this.#statuses.get(serverId)?.compatibility ?? null;
  }

  stateFor(serverId: string): ServerSummary["state"] | null {
    return this.#statuses.get(serverId)?.state ?? null;
  }

  issueFor(serverId: string): ServerConnectionIssue | null {
    return this.#statuses.get(serverId)?.issue ?? null;
  }

  hasIssue(serverId: string): boolean {
    return this.issueFor(serverId) != null;
  }

  hostRestartFor(serverId: string): ServerSummary["hostRestart"] {
    return this.#statuses.get(serverId)?.hostRestart ?? null;
  }

  setHostRestart(serverId: string, hostRestart: ServerSummary["hostRestart"]): boolean {
    const status = this.#mutable(serverId);
    if (status.hostRestart?.state === hostRestart?.state && status.hostRestart?.version === hostRestart?.version)
      return false;
    status.hostRestart = hostRestart;
    return true;
  }

  setState(serverId: string, state: ServerSummary["state"], reason?: string): void {
    const status = this.#mutable(serverId);
    const previous = status.state;
    status.state = state;
    if (state === "offline" && previous !== "offline") {
      logger.warn("Remote server went offline", {
        serverId,
        errorType: reason ?? "state_change",
      });
    }
  }

  setCompatibility(serverId: string, compatibility: ServerCompatibility): void {
    this.#mutable(serverId).compatibility = compatibility;
  }

  startCheckingCompatibility(serverId: string): void {
    this.setCompatibility(serverId, checkingCompatibility(this.#appVersion));
  }

  clearIssue(serverId: string): void {
    this.#mutable(serverId).issue = null;
  }

  clearStaleIssue(serverId: string, issue: { code: string; message: string } | null): void {
    const status = this.#mutable(serverId);
    if (status.issue === issue) status.issue = null;
  }

  markConnected(serverId: string): void {
    const status = this.#mutable(serverId);
    status.state = "online";
    status.compatibility = null;
    status.issue = null;
    status.hostRestart = null;
    status.hostedSleep = null;
    status.hostedIssue = null;
    status.hostedStart = null;
    status.connectionSequence += 1;
    status.capabilitiesPending = false;
  }

  startCapabilityRead(serverId: string): number {
    const status = this.#mutable(serverId);
    status.capabilitiesPending = true;
    return status.connectionSequence;
  }

  endCapabilityRead(serverId: string, connectionSequence: number): void {
    const status = this.#mutable(serverId);
    if (status.connectionSequence === connectionSequence) status.capabilitiesPending = false;
  }

  reportError(serverId: string, error: unknown, fallbackState: ServerSummary["state"] | null = null): void {
    const outcome = classifyRemoteConnectionError(error);
    // While connecting, a failed sign-in step must surface even though the event socket is already open.
    if (outcome.state === "offline" && this.stateFor(serverId) !== "connecting" && this.#hasOpenEventSocket(serverId)) {
      this.#onOpenSocketNetworkError(serverId);
      return;
    }
    const previous = this.stateFor(serverId);
    const { changed } = this.#apply(serverId, outcome, fallbackState);
    if (this.stateFor(serverId) === "offline" && previous !== "offline") {
      logger.warn("Remote server went offline", {
        serverId,
        errorType: describeErrorType(error),
        reference: outcome.issue?.reference ?? null,
      });
    }
    if (changed) this.#onChanged();
  }

  reportTransportError(serverId: string, code: string, message: string): boolean {
    const { changed, suspended } = this.#apply(serverId, classifyTransportError(code, message), null);
    if (changed) this.#onChanged();
    return suspended;
  }

  reportUnreachable(serverId: string, reference?: string, message?: string): void {
    const previous = this.stateFor(serverId);
    const outcome = hostUnreachable(reference, message);
    this.#apply(serverId, outcome, null);
    if (this.stateFor(serverId) === "offline" && previous !== "offline") {
      logger.warn("Remote server went offline", {
        serverId,
        errorType: "unreachable",
        reference: outcome.issue?.reference ?? null,
      });
    }
  }

  reportConnectFailure(serverId: string, failure: unknown): boolean {
    const current = this.issueFor(serverId);
    if (current && !this.#connectFailureIssues.has(current)) return false;
    const previous = this.stateFor(serverId);
    const outcome = classifyConnectFailure(failure);
    if (outcome.issue) this.#connectFailureIssues.add(outcome.issue);
    const { changed } = this.#apply(serverId, outcome, null);
    if (this.stateFor(serverId) === "offline" && previous !== "offline") {
      logger.warn("Remote server went offline", {
        serverId,
        errorType: describeErrorType(failure),
        reference: outcome.issue?.reference ?? null,
      });
    }
    return changed;
  }

  forget(serverId: string): void {
    this.#statuses.delete(serverId);
  }

  #apply(
    serverId: string,
    outcome: RemoteConnectionOutcome,
    fallbackState: ServerSummary["state"] | null,
  ): { changed: boolean; suspended: boolean } {
    const status = this.#mutable(serverId);
    let changed = false;
    if (outcome.hostSupport) {
      const compatibility = {
        ...checkingCompatibility(this.#appVersion),
        hostAppVersion: outcome.hostSupport.appVersion,
        hostProtocol: outcome.hostSupport.protocol,
        capabilities: outcome.hostSupport.capabilities,
      };
      changed ||= !sameCompatibility(status.compatibility, compatibility);
      status.compatibility = compatibility;
    }
    if (outcome.issue && !keepsDamagedDatabaseIssue(status.issue, outcome.issue)) {
      changed ||= !sameIssue(status.issue, outcome.issue);
      status.issue = outcome.issue;
    }
    const state = outcome.state ?? fallbackState;
    if (state) {
      changed ||= status.state !== state;
      status.state = state;
    }
    if (outcome.suspendReconnect) this.#onReconnectSuspended(serverId);
    return { changed, suspended: outcome.suspendReconnect };
  }

  #mutable(serverId: string): MutableStatus {
    const existing = this.#statuses.get(serverId);
    if (existing) return existing;
    const status: MutableStatus = {
      state: "offline",
      compatibility: null,
      issue: null,
      connectionSequence: 0,
      capabilitiesPending: false,
      hostRestart: null,
      hostedSleep: null,
      hostedIssue: null,
      hostedStart: null,
    };
    this.#statuses.set(serverId, status);
    return status;
  }
}

function describeErrorType(error: unknown): string {
  if (error instanceof Error) {
    const cause = "cause" in error ? error.cause : undefined;
    const causeCode =
      cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string" ? cause.code : null;
    const causeName = cause instanceof Error ? cause.name : null;
    const detail = causeCode ?? causeName;
    return detail ? `${error.name}(${detail})` : error.name;
  }
  return typeof error;
}

function keepsDamagedDatabaseIssue(current: ServerConnectionIssue | null, next: ServerConnectionIssue): boolean {
  return current?.reference === DAMAGED_LOCAL_DATABASE_REFERENCE && next.code === "network_unavailable";
}

function sameIssue(left: ServerConnectionIssue | null, right: ServerConnectionIssue): boolean {
  return (
    left?.code === right.code &&
    left?.message === right.message &&
    left?.retryable === right.retryable &&
    left?.reference === right.reference
  );
}

function sameCompatibility(left: ServerCompatibility | null, right: ServerCompatibility): boolean {
  return (
    left != null &&
    left.localAppVersion === right.localAppVersion &&
    left.hostAppVersion === right.hostAppVersion &&
    left.negotiatedProtocol === right.negotiatedProtocol &&
    left.localProtocol.minimum === right.localProtocol.minimum &&
    left.localProtocol.maximum === right.localProtocol.maximum &&
    left.hostProtocol?.minimum === right.hostProtocol?.minimum &&
    left.hostProtocol?.maximum === right.hostProtocol?.maximum &&
    left.capabilities.length === right.capabilities.length &&
    left.capabilities.every((capability, index) => capability === right.capabilities[index])
  );
}
