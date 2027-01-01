import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Workspace } from "react-resizable-panels";

// One realm draws into several windows (the pop-outs), or each full window runs this page alone.
const params = new URLSearchParams(location.search);
const name = params.get("window") ?? "main";
if (name === "layer") {
  const layer = document.body.appendChild(document.createElement("div"));
  layer.style.cssText = "position:fixed;left:0;top:200px;z-index:9";
  layer.innerHTML = `<webview src="${location.origin}/guest.html" style="width:200px;height:80px"></webview>`;
}
const startTabs = (params.get("tabs") ?? "").split(",").filter(Boolean);
const tab = (id: string) => ({ id, title: id, data: { id } });
const single = (id: string, ids: string[]) => ({
  version: 1 as const,
  root: { type: "tabset" as const, id: `${id}-tabs`, tabs: ids.map(tab), selectedId: ids[0], keepWhenEmpty: true },
});
let models: Record<string, any> = { [name]: single(name, startTabs) };
const listeners = new Set<() => void>();
const setModels = (next: typeof models) => { models = next; for (const l of listeners) l(); };
const useModels = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => models);
const handles: Record<string, any> = {};
const windows: Record<string, Window> = { [name]: window };
const log = { mounts: [] as string[], unmounts: [] as string[], tornOff: [] as string[] };

const hosts = new Map<string, HTMLElement>();
function hostOf(id: string) {
  let host = hosts.get(id);
  if (!host) { host = document.createElement("div"); host.style.cssText = "height:100%"; hosts.set(id, host); }
  return host;
}
function Slot({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current!; const host = hostOf(id);
    slot.append(host);
    return () => { if (host.parentNode === slot) host.remove(); };
  }, [id]);
  return <div ref={ref} style={{ height: "100%" }} />;
}
function Body({ id }: { id: string }) {
  const [clicks, setClicks] = useState(0);
  const [mountId] = useState(() => Math.random().toString(36).slice(2));
  useEffect(() => { log.mounts.push(id); return () => void log.unmounts.push(id); }, [id]);
  return <div data-body={id} data-mount={mountId}>
    <button onClick={() => setClicks((n) => n + 1)}>{clicks}</button><input />
    {id === "web" && name === "split" && <webview src={`${location.origin}/guest.html`} style={{ width: 200, height: 100 }} />}
  </div>;
}
function ids(model: any): string[] {
  const visit = (node: any): string[] => node.type === "split" ? node.children.flatMap(visit) : node.tabs.map((t: any) => t.id);
  return visit(model.root);
}
function App() {
  const all = useModels();
  return <>
    {Object.keys(all).map((id) => createPortal(
      <Workspace id={id} dragGroup="mearcode" defaultModel={all[id]}
        onModelChanged={(model: any) => setModels({ ...models, [id]: model })}
        onTearOff={(args: any) => { log.tornOff.push(Object.keys(args).join()); return false; }}
        workspaceRef={(handle: any) => { handles[id] = handle; }}
        renderTabContent={(node: any) => <Slot id={node.id} />}
        style={{ width: "100vw", height: "100vh" }}
        styles={{ tabset: { display: "flex", flexDirection: "column", height: "100%" }, tabPanels: { flex: 1, minHeight: 0 }, tabContent: { height: "100%" } }} />,
      windows[id].document.body, id))}
    {Object.values(all).flatMap(ids).toSorted().map((id) => createPortal(<Body id={id} />, hostOf(id), id))}
  </>;
}
// As apps/web/src/threadPopoutStore.ts does, so nodes drawn in a pop-out are this page's.
function makeNodesWithThisDocument(child: Document) {
  for (const method of ["createElement", "createElementNS", "createTextNode", "createComment", "createDocumentFragment"] as const)
    Object.defineProperty(child, method, { value: (document[method] as any).bind(document) });
}
Object.assign(window, {
  spike: {
    popOut(id: string, tabs: string[], left: number, top: number) {
      const child = window.open("about:blank", `t3-thread-popout:${id}`, `popup,left=${left},top=${top},width=420,height=320`)!;
      makeNodesWithThisDocument(child.document);
      child.document.title = id; child.document.body.style.margin = "0";
      windows[id] = child; setModels({ ...models, [id]: single(id, tabs) });
    },
    touch(id: string) {
      const host = hostOf(id);
      host.querySelector("button")!.click(); host.querySelector("input")!.value = "unsent";
    },
    split: (id: string) => handles[name].moveTab(id, { tabsetId: `${name}-tabs`, region: "right" }),
    points(id: string, tabId?: string) {
      const middle = (e: Element) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
      const doc = windows[id].document;
      return { tab: tabId && middle(doc.querySelector(`[data-tab-id="${tabId}"]`)!), panels: middle(doc.querySelector("[data-tab-panels]")!) };
    },
    state() {
      return {
        windows: Object.fromEntries(Object.entries(models).map(([id, m]) => [id, ids(m)])),
        tabs: Object.fromEntries([...hosts].map(([id, h]) => [id, { mount: h.querySelector("[data-body]")?.getAttribute("data-mount"), clicks: h.querySelector("button")?.textContent, text: h.querySelector("input")?.value, where: Object.keys(windows).find((w) => windows[w].document === h.ownerDocument) }])),
        log,
      };
    },
  },
});
document.body.style.margin = "0"; document.title = name;
createRoot(document.createElement("div")).render(<App />);
