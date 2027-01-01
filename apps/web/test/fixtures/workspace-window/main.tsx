import { createRoot } from "react-dom/client";

import { createWorkspaceTabs } from "../../workspaceTabs";

// A whole web window: its own page, modules and React tree. Its tabs are named in the query.
const { WindowWorkspace, Tabs } = createWorkspaceTabs({
  page: new URLSearchParams(location.search).getAll("tab"),
});
createRoot(document.getElementById("root")!).render(
  <>
    <WindowWorkspace id="page" />
    <Tabs>{({ id }) => `content of ${id}`}</Tabs>
  </>,
);
