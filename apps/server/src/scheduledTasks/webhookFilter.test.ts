import { assert, describe, it } from "@effect/vitest";
import type { ScheduledTaskWebhookFilter } from "@t3tools/contracts/scheduledTask";

import {
  findFailedWebhookFilter,
  withoutFilterCredentials,
  withStoredFilterValues,
} from "./webhookFilter.ts";
import type { WebhookRequest } from "./webhookTemplate.ts";

const issueComment: WebhookRequest = {
  method: "POST",
  path: "/api/hooks/task-1",
  query: "",
  headers: { "content-type": "application/json", "x-github-event": "issue_comment" },
  bodyText: JSON.stringify({
    action: "created",
    issue: { number: 7, labels: [{ name: "bug" }, { name: "needs more info" }], assignees: [] },
    comment: { user: { login: "reporter", type: "User" } },
  }),
};

describe("findFailedWebhookFilter", () => {
  it("matches a wildcard path when any element matches", () => {
    assert.isNull(
      findFailedWebhookFilter(
        [
          { path: "body.issue.labels[].name", op: "equals", value: "needs more info" },
          { path: "body.issue.labels[].name", op: "in", value: ["needs more info", "triage"] },
          { path: "body.issue.labels[].name", op: "startsWith", value: "needs" },
          { path: "body.issue.labels[].name", op: "exists" },
        ],
        issueComment,
      ),
    );
    assert.deepEqual(
      findFailedWebhookFilter(
        [{ path: "body.issue.labels[].name", op: "equals", value: "wontfix" }],
        issueComment,
      ),
      { index: 0, path: "body.issue.labels[].name" },
    );
  });

  it("compares a JSON integer above 2^53 by its exact digits", () => {
    const request = {
      ...issueComment,
      bodyText: '{"id":9007199254740993,"ids":[9007199254740993]}',
    };
    assert.isNull(
      findFailedWebhookFilter(
        [
          { path: "body.id", op: "equals", value: "9007199254740993" },
          { path: "body.ids[]", op: "in", value: ["9007199254740993"] },
        ],
        request,
      ),
    );
  });
});

const webhook = (...filters: ReadonlyArray<ScheduledTaskWebhookFilter>) => ({
  type: "webhook" as const,
  signature: null,
  filters,
});
const equals = (path: string, value: string) => ({ path, op: "equals" as const, value });

describe("withoutFilterCredentials", () => {
  it("shows what an ordinary part of a request is compared with", () => {
    for (const path of [
      "headers.x-github-event",
      "headers.content-type",
      "body.action",
      "body.state",
      "body.comment.author_association",
      "body.comment.authorAssociation",
      "body.author.name",
      "body.author_id",
      "body.authors[].login",
      "body.issue.key",
      "body.project.key",
      "body.issue.fields.project.projectKey",
      "body.keyboard",
      "body.sort_key",
      "body.authority",
      "body.coauthor",
      "body.monkey",
      "body.signal",
      "body.secretary",
      "body.client.state",
      "body.key",
      "body.issues[].key",
      "body.issues.0.key",
      "body.issue.fields.parent.key",
      "body.projectkey",
      "body.groupKey",
      "body.dedup_key",
      "body.object.key",
      "body.public_key",
      "body.keyword",
      "body.commit.authored_date",
      "body.root_path",
      "body.design",
      "body.assigned",
      "body.insights",
      "query.status_code",
    ]) {
      const schedule = webhook(equals(path, "OWNER"));
      assert.deepEqual(withoutFilterCredentials(schedule), schedule, path);
    }
  });

  it("withholds what a credential is compared with", () => {
    for (const path of [
      "headers.authorization",
      "headers.Proxy-Authorization",
      "headers.cookie",
      "headers.x-api-key",
      "headers.x-functions-key",
      "headers.x-key",
      "headers.x-gitlab-token",
      "headers.x-hub-signature-256",
      "headers.x-shopify-hmac-sha256",
      "headers.x-t3-relay-id",
      "headers.x-auth",
      "query.key",
      "query.sig",
      "query.access_token",
      "query.accesstoken",
      "body.token",
      "body.accessToken",
      "body.APIKey",
      "body.apikey",
      "body.private_key",
      "body.value[].clientState",
      "body.client_state",
      "body.passphrase",
      "body.user.password",
      "body.credentials.value",
      "body.secrets[]",
      "body.token2",
      "body.sessionKey",
      "body.app_key",
      "body.application_key",
      "body.consumer_key",
      "body.routing_key",
      "body.account_key",
      "body.passkey",
      "body.hmacKey",
      "body.basicauth",
      "body.auth_code",
      "body.authcode",
      "body.authentication_code",
      "body.hmacsha256",
      "body.client_assertion",
      "headers.x-webhookauth",
      "headers.x-authkey",
      "body.jwt",
      "headers.APIkey",
      "headers.X-APIkey",
      "body.APIkey",
      "body.SECRETkey",
      "body.api.key",
      "body.api.0.key",
      "body.webhook.key",
      "body.signing.key",
      "body.private.key",
      "body.user.key",
      "body.verification_key",
      "body.verificationKey",
      "body.verify_key",
      "body.security_key",
      "body.server_key",
      "body.write_key",
      "body.deploy_key",
      "body.admin_key",
      "body.project_api_key",
      "body.commonkey",
      "body.keys",
      "headers.x-securitykey",
      "headers.x-userkey",
      "headers.x-project-key",
      "headers.x-proxyauthorization",
      "headers.x-idjwt",
      "headers.x-tokenvalue",
      "headers.x-passwordhash",
      "headers.x-hubsig",
      "headers.x-sig-hash",
      "headers.x-sig-header",
      "body.sig_hex",
      "body.sigNonce",
      "body.primaryKey",
      "body.primary.key",
      "headers.x-totp",
      "query.functionkey",
      "query.keys",
      "query.code",
      "body.authorToken",
      "body.authorized_key",
    ]) {
      assert.deepEqual(
        withoutFilterCredentials(
          webhook(equals(path, "SECRET"), { path, op: "in", value: ["SECRET"] }),
        ),
        webhook(equals(path, "[withheld]"), { path, op: "in", value: ["[withheld]"] }),
        path,
      );
    }
  });
});

describe("withStoredFilterValues", () => {
  const token = "headers.x-gitlab-token";
  const stored = webhook(
    equals(token, "SECRET"),
    { path: "query.token", op: "in", value: ["ONE", "TWO"] },
    { path: "body.secret", op: "notEquals", value: "A" },
    { path: "body.secret", op: "notEquals", value: "B" },
    equals("body.action", "opened"),
  );
  const notSecret = { path: "body.secret", op: "notEquals", value: "[withheld]" } as const;

  it("takes a value that was not shown from the stored filter with the same path and op", () => {
    assert.deepEqual(
      withStoredFilterValues(
        webhook(
          equals("body.action", "closed"),
          { path: "query.token", op: "in", value: ["[withheld]", "THREE"] },
          equals(token, "[withheld]"),
          notSecret,
          { ...notSecret },
        ),
        stored,
      ),
      webhook(
        equals("body.action", "closed"),
        { path: "query.token", op: "in", value: ["ONE", "TWO", "THREE"] },
        equals(token, "SECRET"),
        { path: "body.secret", op: "notEquals", value: "A" },
        { path: "body.secret", op: "notEquals", value: "B" },
      ),
    );
    // A thread read withholds the ordinary ones too.
    assert.deepEqual(
      withStoredFilterValues(webhook(equals("body.action", "[withheld]")), stored),
      webhook(equals("body.action", "opened")),
    );
  });

  it("finds none where the stored filters do not say which value is meant", () => {
    for (const [filter, from] of [
      [equals("headers.x-other-token", "[withheld]"), stored],
      [{ path: token, op: "startsWith", value: "[withheld]" }, stored],
      [equals(token, "[withheld]"), undefined],
      [equals(token, "[withheld]"), { type: "interval", everyMs: 60_000 }],
      [equals(token, "[withheld]"), webhook(equals(token, "[withheld]"))],
      // One of two was dropped, and only the values would say which.
      [notSecret, stored],
    ] as const) {
      assert.isUndefined(withStoredFilterValues(webhook(filter), from));
    }
    const lists = webhook(
      { path: "query.token", op: "in", value: ["ONE"] },
      { path: "query.token", op: "in", value: ["TWO"] },
    );
    const withheld = { path: "query.token", op: "in", value: ["[withheld]"] } as const;
    assert.deepEqual(withStoredFilterValues(webhook(withheld, { ...withheld }), lists), lists);
    for (const filters of [
      [{ ...withheld, value: ["[withheld]", "THREE"] }, withheld],
      [withheld, { ...withheld }, { ...withheld, value: ["THREE"] }],
    ]) {
      assert.isUndefined(withStoredFilterValues(webhook(...filters), lists));
    }
  });
});
