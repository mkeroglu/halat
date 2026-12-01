// `oc debug node` ve `oc rsh` oturumu açma penceresi.
import { api, type Pod, type Target } from "./api";
import { errorText, field, fill, h, icon, modal, segments, select } from "./dom";
import { L } from "./i18n";
import { matches } from "./input";

type Mode = "nodes" | "pods";

export function openshiftDialog(open: (t: Target) => void) {
  const { body, close } = modal("OpenShift / Kubernetes", "wide");
  const error = h("p", { class: "form-error", role: "alert" });
  const results = h("div", { class: "results tall" });
  const hint = h("p", { class: "hint" });
  const filter = h("input", { type: "text", spellcheck: "false", autocomplete: "off", oninput: () => draw() });
  const context = h("select", { onchange: () => void loadContext() });
  const namespace = h("select", { onchange: () => void loadPods() });
  const nsField = field(L("Namespace", "Namespace"), namespace);
  let mode: Mode = "nodes";
  let nodes: string[] = [];
  let pods: Pod[] = [];
  let seq = 0;

  /** Yalnızca son isteğin sonucu kullanılır. */
  const load = async <T>(request: () => Promise<T>, use: (v: T) => void) => {
    const mine = ++seq;
    error.textContent = "";
    fill(results, h("p", { class: "hint" }, L("Yükleniyor", "Loading")));
    try {
      const v = await request();
      if (mine === seq) use(v);
    } catch (e) {
      if (mine !== seq) return;
      results.replaceChildren();
      error.textContent = errorText(e);
    }
  };

  const start = (t: Target) => {
    close();
    open(t);
  };

  const draw = () => {
    const q = filter.value;
    if (mode === "nodes") {
      fill(
        results,
        ...nodes.filter((n) => matches(q, [n])).map((node) =>
          h(
            "button",
            { type: "button", class: "result", onclick: () => start({ kind: "oc", oc: { op: "debug", context: context.value, node } }) },
            icon("cluster"),
            h("strong", {}, node),
          ),
        ),
      );
    } else {
      fill(
        results,
        ...pods.filter((p) => matches(q, [p.name, ...p.containers])).flatMap((p) =>
          p.containers.map((container) =>
            h(
              "button",
              {
                type: "button",
                class: "result",
                disabled: p.phase !== "Running",
                onclick: () => start({
                  kind: "oc",
                  oc: { op: "rsh", context: context.value, namespace: namespace.value, pod: p.name, container },
                }),
              },
              icon("terminal"),
              h("strong", {}, p.name),
              h("span", { class: "muted" }, container),
              h("span", { class: "chip" }, p.phase),
            ),
          ),
        ),
      );
    }
    if (!results.childElementCount) results.append(h("p", { class: "hint" }, L("Sonuç yok.", "No results.")));
  };

  const loadPods = () =>
    load(() => api.ocPods(context.value, namespace.value), (v) => {
      pods = v;
      draw();
    });

  const loadContext = () => {
    nsField.hidden = mode === "nodes";
    hint.textContent = mode === "nodes"
      ? L(
          "oc debug, node üzerinde geçici ve yetkili bir pod açar. Node komutları için önce chroot /host yaz. Bitince pod silinene kadar exit yaz; paneli doğrudan kapatırsan pod kalabilir.",
          "oc debug starts a temporary privileged pod on the node. Run chroot /host first to use node commands. When finished, type exit until the pod is removed; closing the pane directly may leave it behind.",
        )
      : L("Seçtiğin container içinde bir kabuk açılır.", "Opens a shell inside the selected container.");
    if (mode === "nodes") {
      return load(() => api.ocNodes(context.value), (v) => {
        nodes = v;
        draw();
      });
    }
    return load(() => api.ocNamespaces(context.value), (v) => {
      const previous = namespace.value;
      namespace.replaceChildren(...v.map((n) => h("option", { value: n }, n)));
      if (v.includes(previous)) namespace.value = previous;
      else if (v.includes("default")) namespace.value = "default";
      if (v.length) void loadPods();
      else {
        pods = [];
        draw();
      }
    });
  };

  body.append(
    field(L("Bağlam (kubeconfig)", "Context (kubeconfig)"), context),
    segments<Mode>(L("Tür", "Type"), [["nodes", L("Node'lar (oc debug)", "Nodes (oc debug)")], ["pods", L("Pod'lar (oc rsh)", "Pods (oc rsh)")]], mode, (m) => {
      mode = m;
      void loadContext();
    }),
    nsField,
    field(L("Ara", "Search"), filter),
    hint,
    error,
    results,
  );
  void load(api.ocContexts, (c) => {
    const options = select(c.all.map((x) => [x, x]), c.current);
    context.replaceChildren(...options.children);
    if (c.all.includes(c.current)) context.value = c.current;
    if (c.all.length) void loadContext();
    else fill(results, h("p", { class: "hint" }, L("kubeconfig içinde bağlam yok. Önce oc login çalıştır.", "kubeconfig has no contexts. Run oc login first.")));
  });
  filter.focus();
}
