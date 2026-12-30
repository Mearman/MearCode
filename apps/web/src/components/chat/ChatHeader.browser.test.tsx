import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
const openedFor = vi.hoisted(() => [] as string[]);
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: (...args: unknown[]) => {
      openedFor.push(threadRef?.threadId ?? "");
      openMenu(...args);
    },
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originKind={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("gives each breadcrumb entry the menu of the thread it names", async () => {
  openedFor.length = 0;
  const environmentId = EnvironmentId.make("environment");
  const ref = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });
  const opened: string[] = [];
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("child")}
      activeThreadTitle="Child"
      isServerThread
      activeProject={null}
      originKind="subagent"
      originTitle="Parent"
      originDescription="Open parent thread: Parent"
      originRef={ref("parent")}
      ancestors={[{ ref: ref("root"), title: "Root" }]}
      onOpenAncestor={(threadRef) => void opened.push(threadRef.threadId)}
      onOpenOrigin={() => {}}
      rightPanelOpen={false}
    />,
  );

  const rightClick = (name: string | RegExp) =>
    screen.getByRole("button", { name }).click({ button: "right" });
  await rightClick("Open parent thread: Parent");
  await rightClick("Open ancestor thread: Root");
  await rightClick("Thread actions for Child");
  expect(openedFor).toEqual(["parent", "root", "child"]);

  await screen.getByRole("button", { name: "Open ancestor thread: Root" }).click();
  expect(opened).toEqual(["root"]);
});

it.each([
  ["launched", "Started by Archived source"],
  ["fork", "Forked from Archived source"],
  ["workflow", "Open workflow run: Archived source"],
] as const)("shows a %s origin outside the thread breadcrumb", async (originKind, description) => {
  const openOrigin = vi.fn();
  const environmentId = EnvironmentId.make("environment");
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Standalone thread"
      isServerThread
      activeProject={{
        id: ProjectId.make("project"),
        environmentId,
        title: "Project",
        workspaceRoot: "/project",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }}
      originKind={originKind}
      originTitle="Archived source"
      originDescription={description}
      onOpenOrigin={openOrigin}
      rightPanelOpen={false}
    />,
  );

  const breadcrumb = screen.getByRole("navigation", { name: "Thread breadcrumb" });
  await expect
    .element(breadcrumb.getByRole("button", { name: "Thread actions for Standalone thread" }))
    .toBeVisible();
  expect(breadcrumb.element().textContent).not.toContain("Archived source");
  await expect.element(breadcrumb.getByText("/", { exact: true })).toBeVisible();
  expect(breadcrumb.element().querySelectorAll("li")).toHaveLength(3);
  const provenance = screen.getByRole("button", { name: description });
  await expect.element(provenance).toHaveTextContent(description);
  await provenance.click();
  expect(openOrigin).toHaveBeenCalledOnce();
});
