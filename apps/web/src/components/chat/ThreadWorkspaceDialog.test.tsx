import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { MissingWorkspaceWarning } from "./ThreadWorkspaceDialog";

it("names the missing folder, and says when it is one that cannot be read", () => {
  const warning = (path: string) =>
    renderToStaticMarkup(
      <MissingWorkspaceWarning
        thread={{ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") }}
        path={path}
        changeProject
        canMove
        canLeaveProject
        checking={false}
        onCheck={() => undefined}
      />,
    );
  expect(warning("/work/shop")).toContain("/work/shop");
  const unreadable = warning("/dev/null/unreadable-folder");
  expect(unreadable).not.toContain("unreadable-folder");
  expect(unreadable).toContain("Unreadable folder");
  expect(unreadable).toContain("Change project folder");
});
