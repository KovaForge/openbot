import {
  type BoardCardStatus,
  MAX_BOARD_CARDS,
  MAX_BOARD_DESCRIPTION,
  MAX_BOARD_TAG,
  MAX_BOARD_TAGS,
  MAX_BOARD_TITLE,
} from "@openbot/contracts/ipc";

export const MAX_BULK_CARDS = 50;
const MAX_IMPORT_BOARD_CARDS = MAX_BOARD_CARDS - 200;

export const BOARD_STATUSES = [
  "backlog",
  "scheduled",
  "ready",
  "in_progress",
  "needs_you",
  "done",
  "cancelled",
] as const satisfies readonly BoardCardStatus[];

const text = { type: "string" } as const;
const nullableText = { type: ["string", "null"] } as const;
const time = { type: "string", format: "date-time" } as const;
const nullableTime = { type: ["string", "null"], format: "date-time" } as const;
const status = { type: "string", enum: BOARD_STATUSES } as const;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = <Schema>(description: string, schema: Schema) => ({
  description,
  content: { "application/json": { schema } },
});
const query = <Schema = typeof text>(name: string, description: string, schema?: Schema) => ({
  name,
  in: "query",
  description,
  schema: schema ?? text,
});
const limit = query("limit", "The number of items on one page.", {
  type: "integer",
  minimum: 1,
  maximum: 200,
  default: 100,
});
const errors = {
  400: json("The request is not valid.", ref("Error")),
  401: json("The token is not valid. Read the files again: OpenBot makes a new token at each start.", ref("Error")),
};
const bodyErrors = {
  ...errors,
  413: json("The body is larger than 1 MiB.", ref("Error")),
  415: json("Content-Type is not application/json.", ref("Error")),
};
const cardBody = <Schema>(schema: Schema) => ({ required: true, content: { "application/json": { schema } } });

export const BOARD_OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "OpenBot Board API",
    version: "1.0.0",
    description:
      "Feeds cards from other tools to the OpenBot Board. The address and the token are in the files `url` and `board-token` of the automation folder. Both change at each start of OpenBot.",
  },
  servers: [{ url: "http://127.0.0.1:{port}", variables: { port: { default: "0" } } }],
  security: [{ token: [] }],
  paths: {
    "/v1/openapi.json": {
      get: {
        operationId: "getBoardOpenApi",
        summary: "This document",
        responses: { 200: json("The document.", { type: "object" }), 401: errors[401] },
      },
    },
    "/v1/board/channels": {
      get: {
        operationId: "listBoardChannels",
        summary: "The channels that can get cards",
        responses: {
          200: json("The channels with an agent that allows Local scripts.", {
            type: "object",
            required: ["channels"],
            properties: { channels: { type: "array", items: ref("Channel") } },
          }),
          401: errors[401],
        },
      },
    },
    "/v1/board/cards": {
      get: {
        operationId: "searchBoardCards",
        summary: "Search the cards, oldest first. All filters must match.",
        parameters: [
          query("tag", "An exact tag."),
          query("url", "The exact source address."),
          query("repo", "The source repository, `owner/name`. Ignores case."),
          query("number", "The issue or pull request number.", { type: "integer", minimum: 1 }),
          query("action", "The source action."),
          query("dedupeKey", "An exact dedupe key."),
          query("dedupeKeyPrefix", "The start of the dedupe key."),
          query("status", "The status.", status),
          query("channelId", "The channel."),
          query("after", "`nextAfter` of the page before."),
          limit,
        ],
        responses: {
          200: json("One page.", {
            type: "object",
            required: ["cards", "nextAfter"],
            properties: { cards: { type: "array", items: ref("Card") }, nextAfter: nullableText },
          }),
          ...errors,
        },
      },
      post: {
        operationId: "createBoardCard",
        summary: "Add one card to Backlog. A dedupe key that has a card returns that card without a change.",
        description: `Adds one card to Backlog. Stops adding new cards once the Board reaches ${MAX_IMPORT_BOARD_CARDS} cards.`,
        requestBody: cardBody(ref("NewCard")),
        responses: {
          200: json("The key had a card.", ref("StoredCard")),
          201: json("The card is new.", ref("StoredCard")),
          ...bodyErrors,
        },
      },
    },
    "/v1/board/cards/bulk": {
      post: {
        operationId: "bulkCreateBoardCards",
        summary: "Add cards to Backlog. One card that is not valid does not stop the others.",
        description: `Adds 1 to ${MAX_BULK_CARDS} cards to Backlog. Stops adding new cards once the Board reaches ${MAX_IMPORT_BOARD_CARDS} cards.`,
        requestBody: cardBody({
          type: "object",
          required: ["cards"],
          additionalProperties: false,
          properties: { cards: { type: "array", minItems: 1, maxItems: MAX_BULK_CARDS, items: ref("NewCard") } },
        }),
        responses: {
          200: json("One result for each card, in the order of the request.", {
            type: "object",
            required: ["results"],
            properties: {
              results: { type: "array", items: { oneOf: [ref("StoredCard"), ref("FailedCard")] } },
            },
          }),
          ...bodyErrors,
        },
      },
    },
    "/v1/board/cards/{cardId}": {
      get: {
        operationId: "getBoardCard",
        summary: "Read one card",
        parameters: [{ name: "cardId", in: "path", required: true, schema: text }],
        responses: { 200: json("The card.", ref("Card")), 401: errors[401], 404: json("Not found.", ref("Error")) },
      },
    },
    "/v1/board/activity": {
      get: {
        operationId: "listBoardActivity",
        summary: "The status changes of the cards that this API added, oldest first",
        description:
          "OpenBot finds the changes when you call this route. A status that starts and ends between two calls is not in the list. The last status always is.",
        parameters: [
          query("after", "`nextAfter` of the last call. Omit it to read from the start.", {
            type: "integer",
            minimum: 0,
            default: 0,
          }),
          limit,
        ],
        responses: {
          200: json("Save `nextAfter` and send it as `after` next time. Call again until it does not change.", {
            type: "object",
            required: ["events", "nextAfter"],
            properties: { events: { type: "array", items: ref("Event") }, nextAfter: { type: "integer" } },
          }),
          ...errors,
        },
      },
    },
  },
  components: {
    securitySchemes: { token: { type: "http", scheme: "bearer" } },
    schemas: {
      Error: { type: "object", required: ["error"], properties: { error: text } },
      Channel: { type: "object", required: ["id", "title"], properties: { id: text, title: text } },
      Source: {
        type: "object",
        required: ["url"],
        additionalProperties: false,
        examples: [
          {
            url: "https://github.com/owner/name/pull/12",
            repo: "owner/name",
            number: 12,
            action: "review",
          },
        ],
        properties: {
          url: { type: "string", format: "uri", maxLength: 2048, description: "http or https, with no user name." },
          repo: { type: ["string", "null"], maxLength: 200, pattern: "^[\\w.-]+/[\\w.-]+$" },
          number: { type: ["integer", "null"], minimum: 1 },
          action: { type: ["string", "null"], maxLength: 64, pattern: "^[a-z0-9][a-z0-9_-]*$" },
        },
      },
      NewCard: {
        type: "object",
        required: ["dedupeKey", "title", "channelId"],
        additionalProperties: false,
        examples: [
          {
            dedupeKey: "github:owner/name:pull:12:review",
            title: "Review owner/name#12",
            description: "Requested review from GitHub notification.",
            channelId: "channel-id-from-listBoardChannels",
            tags: ["github", "pr-review"],
            source: {
              url: "https://github.com/owner/name/pull/12",
              repo: "owner/name",
              number: 12,
              action: "review",
            },
          },
        ],
        properties: {
          dedupeKey: { type: "string", pattern: "^[\\x21-\\x7e]{1,256}$" },
          title: { type: "string", minLength: 1, maxLength: MAX_BOARD_TITLE },
          description: { type: "string", maxLength: MAX_BOARD_DESCRIPTION, default: "" },
          channelId: text,
          startAt: {
            ...nullableTime,
            description: "Optional. Leave omitted or null to keep Backlog unscheduled; auto-schedules on release.",
          },
          dueAt: { ...nullableTime, description: "Not before startAt when startAt is set." },
          tags: {
            type: "array",
            maxItems: MAX_BOARD_TAGS,
            description: "The tag `awaiting-mixed-models` is reserved.",
            items: { type: "string", maxLength: MAX_BOARD_TAG },
          },
          source: { oneOf: [ref("Source"), { type: "null" }] },
        },
      },
      Card: {
        type: "object",
        required: ["id", "dedupeKey", "source", "title", "status", "channelId"],
        properties: {
          id: text,
          dedupeKey: { ...nullableText, description: "null for a card that a person or an agent made." },
          source: { oneOf: [ref("Source"), { type: "null" }] },
          title: text,
          description: text,
          status,
          tags: { type: "array", items: text },
          channelId: text,
          parentId: nullableText,
          startAt: nullableTime,
          dueAt: nullableTime,
          completedAt: nullableTime,
          cancelledAt: nullableTime,
          needsYouKind: nullableText,
          needsYouReason: nullableText,
          lastUpdate: { ...nullableText, description: "The start of the last answer of an agent." },
          evidenceLinks: {
            type: "array",
            items: { type: "object", required: ["label", "url"], properties: { label: text, url: text } },
          },
          createdAt: time,
          updatedAt: time,
        },
      },
      StoredCard: {
        type: "object",
        required: ["index", "dedupeKey", "result", "cardId", "card"],
        properties: {
          index: { type: "integer" },
          dedupeKey: text,
          result: { type: "string", enum: ["created", "existing"] },
          cardId: text,
          card: {
            oneOf: [ref("Card"), { type: "null" }],
            description: "null when a person moved the card to a channel that this API does not show.",
          },
        },
      },
      FailedCard: {
        type: "object",
        required: ["index", "dedupeKey", "result", "error"],
        properties: {
          index: { type: "integer" },
          dedupeKey: nullableText,
          result: { type: "string", const: "failed" },
          error: text,
        },
      },
      Event: {
        type: "object",
        required: ["sequence", "previousStatus", "status", "observedAt", "card"],
        properties: {
          sequence: { type: "integer" },
          previousStatus: nullableText,
          status,
          observedAt: { ...time, description: "When OpenBot found the change." },
          card: ref("Card"),
        },
      },
    },
  },
} as const;
