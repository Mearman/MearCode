/// <reference lib="dom" />
/**
 * What a person does with a machine that runs the other product: pairs it, finds a thread, talks to
 * the agent, answers it, approves, stops it, and loses the connection for a while.
 *
 * Only what both products show is used to find a control, so that one journey drives either client.
 */
import type { Page } from "playwright-core";

export interface Journey {
  /** The client, already signed in to the server that serves it. */
  readonly page: Page;
  readonly client: string;
  /** The other machine, by the address that can be cut and a code to pair with it. */
  readonly server: { readonly url: string; readonly pairingCode: string };
  /** The title of a thread on the other machine, in which the agent has said `opened`. */
  readonly thread: string;
  /** Makes the other machine's address unreachable and drops the connections to it. */
  readonly cut: () => Promise<void>;
  readonly heal: () => Promise<void>;
  /** Connections that reached the other machine through that address. */
  readonly connections: () => Promise<number>;
  /** Lets the agent go on, and settles once it has. */
  readonly letAgentGoOn: () => Promise<void>;
  /** Settles once the agent has been told to stop. */
  readonly agentStopped: () => Promise<void>;
  /** Whether the client says that an idle thread's queue is held, which stock clients do not. */
  readonly showsHolds: boolean;
  readonly step: (name: string) => void;
}

/**
 * Signs `page` in to the server that serves its client. After pairing, a client changes the address first and then loads itself again, and a navigation that starts between the two can lose to that load, so this settles only once a document that did not start at the pairing page has loaded.
 */
export async function signIn(page: Page, client: string, code: string): Promise<void> {
  await page.addInitScript(() => {
    const { pathname } = window.location;
    window.addEventListener("load", () => {
      document.documentElement.dataset.startedAt = pathname;
    });
  });
  await page.goto(`${client}/pair#token=${code}`);
  await page
    .locator('html[data-started-at]:not([data-started-at="/pair"])')
    .waitFor({ state: "attached" });
}

export async function drive(journey: Journey): Promise<void> {
  const { page, server, step } = journey;
  const composer = page.getByRole("textbox");
  const said = (reply: string) =>
    page.locator('[data-message-role="assistant"]').getByText(reply, { exact: true }).waitFor();
  const send = async (message: string) => {
    await composer.fill(message);
    await page.getByRole("button", { name: "Submit message", exact: true }).click();
  };

  step("pair");
  await page.goto(`${journey.client}/settings/connections`);
  await page.getByRole("button", { name: "Add environment", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add Environment", exact: true });
  await dialog.getByPlaceholder("backend.example.com").fill(server.url);
  await dialog.getByPlaceholder("PAIRCODE").fill(server.pairingCode);
  await dialog.getByRole("button", { name: "Add environment", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("dialog", { name: "Settings", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();

  step("list");
  const row = page.locator("li[data-thread-item]", { hasText: journey.thread });
  await row.waitFor();

  step("open");
  // Closing Settings opens a new draft. Until it has, that navigation could follow this one.
  await page.waitForURL("**/draft/*");
  // The rows can still move while the lists of both machines settle, and both clients drop a pointer press on a row that has just moved. A click without a pointer, as assistive technology sends, is not dropped.
  await row.locator("[data-sidebar-row]").dispatchEvent("click");
  await said("said opened");

  step("send");
  await send("check:say received");
  await said("said received");

  step("declare an output");
  await send("check:output");
  await said("continued after declaring");
  if (journey.showsHolds) {
    await row.getByLabel("Unread output").waitFor();
    await page
      .getByRole("button", { name: /^Outputs/ })
      .last()
      .click();
    const outputs = page.getByRole("dialog", { name: "Outputs" });
    await outputs.getByText("Migration report", { exact: true }).waitFor();
    await outputs.getByRole("button", { name: "Mark done" }).click();
    await row.getByLabel("Unread output").waitFor({ state: "hidden" });
    await outputs.getByRole("button", { name: "Go to source" }).click();
    await page.getByText("The migration passed.", { exact: true }).waitFor();
    await page.reload();
    await page
      .getByRole("button", { name: /^Outputs/ })
      .last()
      .click();
    await page
      .getByRole("dialog", { name: "Outputs" })
      .getByRole("button", { name: "Mark unread" })
      .waitFor();
    await page.keyboard.press("Escape");
  } else {
    await page.getByText("The migration passed.", { exact: true }).waitFor();
  }

  step("answer");
  await send("check:ask");
  // Not the first choice, which could be sent as a default. Choosing is what sends it.
  await page.getByRole("button", { name: "Indigo" }).click();
  await said("answered Indigo");

  step("approve");
  await send("check:approve");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await said("approval allowed");

  step("stop");
  await send("check:hold");
  await said("holding");
  if (journey.showsHolds) {
    // With the modifier: the message queues, where the default is to steer.
    await composer.fill("check:say released");
    await composer.press("ControlOrMeta+Enter");
    await page.locator('[data-thread-queue="true"]').getByText("check:say released").waitFor();
  }
  await page.getByRole("button", { name: "Stop generation", exact: true }).press("Enter");
  await journey.agentStopped();
  await page.getByRole("button", { name: /^Stop(ping| generation)$/ }).waitFor({ state: "hidden" });

  if (journey.showsHolds) {
    step("release the held queue");
    // The other machine records no cause, so the client claims none.
    await page.getByText("Queue paused · 1 message waiting", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Resume queue", exact: true }).click();
    await said("said released");
    await page.getByText("Queue paused", { exact: false }).waitFor({ state: "hidden" });
  }

  step("recover from a dropped connection");
  // With the key: after a clicked Stop, both clients ignore clicks on Send for a moment.
  await composer.fill("check:wait");
  await composer.press("Enter");
  await said("waiting");
  const before = await journey.connections();
  await journey.cut();
  await journey.letAgentGoOn();
  await journey.heal();
  await said("went on alone");
  if ((await journey.connections()) === before) {
    throw new Error("The client showed what it missed without a new connection to the machine.");
  }
  await send("check:say again");
  await said("said again");
}
