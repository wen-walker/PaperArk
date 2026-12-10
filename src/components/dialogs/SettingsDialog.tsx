import { useEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTheme } from "../../hooks/useTheme";
import * as db from "../../services/db";
import type { AiProviderConfig } from "../../types";

interface Props { onClose: () => void }
type TestState = { status: "idle" | "testing" | "success" | "error"; message: string };
type SettingsTab = "ai" | "extract" | "library" | "appearance";
type ProviderModels = Record<string, string[]>;

const idleTest: TestState = { status: "idle", message: "" };
const MODEL_OPTIONS: Record<string, string[]> = {
  deepseek: ["deepseek-v4-flash", "deepseek-v4-pro"],
  glm: ["glm-5", "glm-4.7", "glm-4.7-flashx"],
  qwen: ["qwen3.8-max", "qwen3.7-plus", "qwen-plus", "qwen-max", "qwen-turbo"],
  kimi: ["kimi-k3", "kimi-k2.6"],
  mimo: ["mimo-v2.5-pro", "mimo-v2.5"],
  custom: [],
};

function parseModelList(value: string): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

interface ModelComboboxProps {
  value: string;
  options: string[];
  protectedModel: string | null;
  onChange: (value: string) => void;
  onSelect: (value: string) => void;
  onCommit: () => void;
  onDelete: (model: string) => void;
}

function ModelCombobox({ value, options, protectedModel, onChange, onSelect, onCommit, onDelete }: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const leaveCombobox = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setOpen(false);
    onCommit();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
    } else if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "Enter") {
      event.currentTarget.blur();
    }
  };

  const addNewModel = () => {
    onChange("");
    setOpen(false);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  return <div className="model-combobox" onBlur={leaveCombobox}>
    <div className="model-combobox-control">
      <input ref={inputRef} value={value} onChange={(event) => onChange(event.target.value)} onFocus={() => setOpen(true)} onKeyDown={handleKeyDown} placeholder="输入模型 ID" role="combobox" aria-expanded={open} aria-autocomplete="list" />
      <button type="button" className="model-combobox-toggle" onClick={() => setOpen((current) => !current)} aria-label="展开模型列表" aria-expanded={open}><span aria-hidden="true" /></button>
    </div>
    {open && <div className="model-combobox-menu" role="listbox">
      <div className="model-combobox-options">
        {options.length === 0 && <div className="model-combobox-empty">暂无已保存模型</div>}
        {options.map((model) => <div key={model} className={`model-combobox-option${model === value ? " selected" : ""}`} role="option" aria-selected={model === value}>
          <button type="button" className="model-combobox-value" onClick={() => { onSelect(model); setOpen(false); }}>{model}</button>
          <button type="button" className="model-combobox-delete" onClick={() => onDelete(model)} disabled={model === protectedModel} title={model === protectedModel ? "当前使用的模型不能删除" : "从列表中删除"} aria-label={`删除模型 ${model}`}>×</button>
        </div>)}
      </div>
      <button type="button" className="model-combobox-add" onClick={addNewModel}>添加新模型</button>
    </div>}
  </div>;
}

function StatusBadge({ provider }: { provider: AiProviderConfig }) {
  const text = provider.active ? "使用中" : provider.verified ? "已验证" : provider.configured ? "待验证" : "未配置";
  return <span className={`service-status${provider.verified || provider.active ? " configured" : ""}`}><span />{text}</span>;
}

export function SettingsDialog({ onClose }: Props) {
  const { theme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<SettingsTab>("library");
  const [providers, setProviders] = useState<AiProviderConfig[]>([]);
  const [selectedId, setSelectedId] = useState("deepseek");
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [showKey, setShowKey] = useState(false);
  const [mineruKey, setMineruKey] = useState("");
  const [showMineruKey, setShowMineruKey] = useState(false);
  const [mineruTest, setMineruTest] = useState<TestState>(idleTest);
  const [libraryRoot, setLibraryRoot] = useState("");
  const [newLibraryRoot, setNewLibraryRoot] = useState("");
  const [migrationMode, setMigrationMode] = useState<"copy" | "move">("copy");
  const [migrating, setMigrating] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [customModels, setCustomModels] = useState<ProviderModels>({});
  const [hiddenModels, setHiddenModels] = useState<ProviderModels>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});

  const selected = useMemo(
    () => providers.find((provider) => provider.id === selectedId) ?? providers[0],
    [providers, selectedId],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([db.getAllConfig(), db.getAiProviders()]).then(([entries, loadedProviders]) => {
      if (cancelled) return;
      const value = (key: string) => entries.find((entry) => entry.key === key)?.value ?? "";
      const root = value("library_root");
      setLibraryRoot(root);
      setNewLibraryRoot(root);
      setMineruKey(value("mineru_api_key"));
      setProviders(loadedProviders);
      const loadedCustomModels: ProviderModels = {};
      const loadedHiddenModels: ProviderModels = {};
      const loadedModelDrafts: Record<string, string> = {};
      for (const provider of loadedProviders) {
        loadedCustomModels[provider.id] = parseModelList(value(`ai_provider_${provider.id}_custom_models`));
        loadedHiddenModels[provider.id] = parseModelList(value(`ai_provider_${provider.id}_hidden_models`));
        loadedModelDrafts[provider.id] = provider.model;
      }
      setCustomModels(loadedCustomModels);
      setHiddenModels(loadedHiddenModels);
      setModelDrafts(loadedModelDrafts);
      setSelectedId(loadedProviders.find((provider) => provider.active)?.id ?? loadedProviders[0]?.id ?? "deepseek");
    }).catch((reason) => setError(`设置加载失败：${String(reason)}`));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 2600);
    return () => window.clearTimeout(timer);
  }, [message]);

  const updateSelected = (patch: Partial<AiProviderConfig>) => {
    setProviders((current) => current.map((provider) => provider.id === selectedId
      ? { ...provider, ...patch, verified: false }
      : provider));
    setTests((current) => ({ ...current, [selectedId]: idleTest }));
  };

  const saveProvider = async (provider = selected) => {
    if (!provider) return;
    setError("");
    try {
      setProviders(await db.saveAiProvider(provider));
    } catch (reason) { setError(String(reason)); }
  };

  const selectModel = (model: string) => {
    if (!selected) return;
    const updated = { ...selected, model };
    setModelDrafts((current) => ({ ...current, [selected.id]: model }));
    setProviders((current) => current.map((provider) => provider.id === selected.id ? updated : provider));
    setTests((current) => ({ ...current, [selected.id]: idleTest }));
    void saveProvider(updated);
  };

  const saveModelList = async (providerId: string, kind: "custom" | "hidden", models: string[]) => {
    await db.setConfig(`ai_provider_${providerId}_${kind}_models`, JSON.stringify(models));
  };

  const rememberVerifiedModel = async (providerId: string, model: string) => {
    const defaults = MODEL_OPTIONS[providerId] ?? [];
    const nextHidden = (hiddenModels[providerId] ?? []).filter((item) => item !== model);
    if (nextHidden.length !== (hiddenModels[providerId] ?? []).length) {
      setHiddenModels((current) => ({ ...current, [providerId]: nextHidden }));
      await saveModelList(providerId, "hidden", nextHidden);
    }
    if (!defaults.includes(model) && !(customModels[providerId] ?? []).includes(model)) {
      const nextCustom = [...(customModels[providerId] ?? []), model];
      setCustomModels((current) => ({ ...current, [providerId]: nextCustom }));
      await saveModelList(providerId, "custom", nextCustom);
    }
  };

  const testProvider = async () => {
    if (!selected) return;
    const model = (modelDrafts[selected.id] ?? selected.model).trim();
    if (!selected.api_key.trim() || !selected.api_url.trim() || !model) {
      setTests((current) => ({ ...current, [selected.id]: { status: "error", message: "请完整填写 API Key、接口地址和模型" } }));
      return;
    }
    setTests((current) => ({ ...current, [selected.id]: { status: "testing", message: "正在验证接口与模型…" } }));
    try {
      const result = await db.testAiProvider({ ...selected, model });
      await rememberVerifiedModel(selected.id, model);
      const loadedProviders = await db.getAiProviders();
      setProviders(loadedProviders);
      setModelDrafts((current) => ({ ...current, [selected.id]: model }));
      setTests((current) => ({ ...current, [selected.id]: { status: "success", message: result } }));
    } catch (reason) {
      setTests((current) => ({ ...current, [selected.id]: { status: "error", message: String(reason) } }));
    }
  };

  const enableProvider = async () => {
    if (!selected) return;
    const model = (modelDrafts[selected.id] ?? selected.model).trim();
    const knownModels = [...new Set([
      ...(MODEL_OPTIONS[selected.id] ?? []).filter((item) => !(hiddenModels[selected.id] ?? []).includes(item)),
      ...(customModels[selected.id] ?? []),
    ])];
    if (!knownModels.includes(model)) {
      setError("新模型需要先测试连接");
      return;
    }
    try {
      await db.saveAiProvider({ ...selected, model });
      setProviders(await db.setActiveAiProvider(selected.id));
      setModelDrafts((current) => ({ ...current, [selected.id]: model }));
      setMessage(`已切换到 ${selected.display_name}`);
    } catch (reason) { setError(String(reason)); }
  };

  const testMineru = async () => {
    if (!mineruKey.trim()) return setMineruTest({ status: "error", message: "请先填写 API Key" });
    setMineruTest({ status: "testing", message: "正在验证…" });
    try {
      if (!mineruKey.includes("****")) await db.setConfig("mineru_api_key", mineruKey);
      setMineruTest({ status: "success", message: await db.testMineruApi() });
    } catch (reason) { setMineruTest({ status: "error", message: String(reason) }); }
  };

  const chooseLibraryRoot = async () => {
    const selectedPath = await open({ directory: true, multiple: false, title: "选择新文献库位置" });
    if (typeof selectedPath === "string") setNewLibraryRoot(selectedPath);
  };

  const migrateLibrary = async () => {
    if (!newLibraryRoot || newLibraryRoot === libraryRoot) return;
    if (!window.confirm(`确定要${migrationMode === "move" ? "移动" : "复制"}文献库到「${newLibraryRoot}」吗？`)) return;
    setMigrating(true); setError("");
    try {
      await db.changeLibraryRoot(newLibraryRoot, migrationMode === "move");
      setLibraryRoot(newLibraryRoot); setMessage("文献库已迁移，重启应用后生效");
    } catch (reason) { setError(String(reason)); }
    finally { setMigrating(false); }
  };

  const currentTest = selected ? tests[selected.id] ?? idleTest : idleTest;
  const defaultModels = selected ? MODEL_OPTIONS[selected.id] ?? [] : [];
  const hiddenForSelected = selected ? hiddenModels[selected.id] ?? [] : [];
  const customForSelected = selected ? customModels[selected.id] ?? [] : [];
  const selectedModelDraft = selected ? modelDrafts[selected.id] ?? selected.model : "";
  const modelOptions = [...new Set([
    ...defaultModels.filter((model) => !hiddenForSelected.includes(model)),
    ...customForSelected,
  ])];
  const selectedModelIsKnown = Boolean(selectedModelDraft.trim()) && modelOptions.includes(selectedModelDraft.trim());

  const deleteModel = async (model: string) => {
    if (!selected || (selected.active && selected.model === model)) return;
    setError("");
    try {
      if (defaultModels.includes(model)) {
        const nextHidden = [...new Set([...hiddenForSelected, model])];
        setHiddenModels((current) => ({ ...current, [selected.id]: nextHidden }));
        await saveModelList(selected.id, "hidden", nextHidden);
      } else {
        const nextCustom = customForSelected.filter((item) => item !== model);
        setCustomModels((current) => ({ ...current, [selected.id]: nextCustom }));
        await saveModelList(selected.id, "custom", nextCustom);
      }
    } catch (reason) { setError(String(reason)); }
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !migrating) onClose(); }}>
      <div className="settings-dialog settings-dialog-redesign" onClick={(event) => event.stopPropagation()}>
        <div className="settings-header settings-header-sticky">
          <h2>⚙️ 设置</h2>
          <div className="settings-header-actions"><button className="btn-icon" onClick={onClose}>✕</button></div>
        </div>
        <div className="settings-body settings-body-redesign settings-shell">
          <nav className="settings-sidebar" aria-label="设置分类">
            <button className={activeTab === "library" ? "active" : ""} onClick={() => setActiveTab("library")}><span>📂</span><div><strong>文献库</strong><small>存储与迁移</small></div></button>
            <button className={activeTab === "ai" ? "active" : ""} onClick={() => setActiveTab("ai")}><span>✨</span><div><strong>AI 模型</strong><small>翻译与单词查询</small></div></button>
            <button className={activeTab === "extract" ? "active" : ""} onClick={() => setActiveTab("extract")}><span>📄</span><div><strong>PDF 提取</strong><small>MinerU 服务</small></div></button>
            <button className={activeTab === "appearance" ? "active" : ""} onClick={() => setActiveTab("appearance")}><span>🎨</span><div><strong>外观</strong><small>主题显示</small></div></button>
          </nav>

          <main className="settings-content">
            <div className="settings-toast-region" aria-live="polite" aria-atomic="true">
              {error && <div className="settings-global-error" role="alert">⚠ {error}</div>}
              {message && <div className="settings-success-message" role="status">✓ {message}</div>}
            </div>

            {activeTab === "ai" && <section className="settings-section">
              <div className="settings-page-heading"><h3>AI 模型服务</h3><p>选择服务商，完成配置和连接验证后设为当前使用</p></div>
              <div className="provider-picker">
                {providers.map((provider) => <button key={provider.id} className={`provider-picker-item${provider.id === selected?.id ? " selected" : ""}${provider.active ? " active" : ""}`} onClick={() => { setSelectedId(provider.id); setShowKey(false); }}><strong>{provider.display_name}</strong><StatusBadge provider={provider} /></button>)}
              </div>
              {selected && <div className="settings-surface service-surface provider-editor">
                <div className="service-heading"><div><h4>{selected.display_name}</h4><p>兼容 OpenAI Chat Completions 协议</p></div><div className="service-heading-actions"><button className="api-test-button" onClick={testProvider} disabled={currentTest.status === "testing"}>{currentTest.status === "testing" ? "测试中…" : "测试连接"}</button><button className="btn-primary btn-small" onClick={enableProvider} disabled={!selected.verified || !selectedModelIsKnown || selected.active}>{selected.active ? "当前使用" : "设为使用"}</button></div></div>
                <label className="settings-field-label">API Key</label>
                <div className="secret-input-row"><input type={showKey ? "text" : "password"} value={selected.api_key} onChange={(event) => updateSelected({ api_key: event.target.value })} onBlur={() => saveProvider()} placeholder="输入 API Key" /><button onClick={() => setShowKey((value) => !value)}>{showKey ? "隐藏" : "显示"}</button><button className="secret-clear" onMouseDown={(event) => event.preventDefault()} onClick={() => updateSelected({ api_key: "" })}>清空</button></div>
                <div className="provider-field-grid">
                  <label><span>Base URL 或完整接口地址</span><input value={selected.api_url} onChange={(event) => updateSelected({ api_url: event.target.value })} onBlur={() => saveProvider()} placeholder="https://example.com/v1" /></label>
                  <label><span>模型</span><ModelCombobox key={selected.id} value={selectedModelDraft} options={modelOptions} protectedModel={selected.active ? selected.model : null} onChange={(model) => { setModelDrafts((current) => ({ ...current, [selected.id]: model })); setTests((current) => ({ ...current, [selected.id]: idleTest })); }} onSelect={selectModel} onCommit={() => { if (selectedModelIsKnown && selectedModelDraft !== selected.model) selectModel(selectedModelDraft); }} onDelete={deleteModel} />
                  </label>
                </div>
                {selected.id === "qwen" && <p className="provider-url-hint">百炼工作空间 Base URL 可直接填写到 <code>/compatible-mode/v1</code>，程序会自动补全 <code>/chat/completions</code>。</p>}
                <div className="settings-row-control"><div><strong>思考模式</strong><small>仅在当前服务和模型支持时启用</small></div><button type="button" className={`settings-toggle${selected.thinking_enabled ? " active" : ""}`} onClick={() => updateSelected({ thinking_enabled: !selected.thinking_enabled })} onBlur={() => saveProvider()}><span /></button></div>
                {currentTest.status !== "idle" && <div className={`api-test-result ${currentTest.status}`}><span>{currentTest.status === "success" ? "✓" : currentTest.status === "error" ? "!" : ""}</span>{currentTest.message}</div>}
              </div>}
            </section>}

            {activeTab === "extract" && <section className="settings-section">
              <div className="settings-page-heading"><h3>PDF 提取</h3><p>配置 MinerU，用于 PDF 全文结构化提取</p></div>
              <div className="settings-surface service-surface"><div className="service-heading"><div><h4>MinerU</h4><p>提取段落、表格、图片和公式</p></div><button className="api-test-button" onClick={testMineru}>测试连接</button></div><label className="settings-field-label">API Key</label><div className="secret-input-row"><input type={showMineruKey ? "text" : "password"} value={mineruKey} onChange={(event) => { setMineruKey(event.target.value); setMineruTest(idleTest); }} onBlur={() => { if (!mineruKey.includes("****")) db.setConfig("mineru_api_key", mineruKey); }} /><button onClick={() => setShowMineruKey((value) => !value)}>{showMineruKey ? "隐藏" : "显示"}</button></div>{mineruTest.status !== "idle" && <div className={`api-test-result ${mineruTest.status}`}><span>{mineruTest.status === "success" ? "✓" : mineruTest.status === "error" ? "!" : ""}</span>{mineruTest.message}</div>}</div>
            </section>}

            {activeTab === "library" && <section className="settings-section">
              <div className="settings-page-heading"><h3>文献库</h3><p>管理本地文献、提取文件和数据库的存放位置</p></div>
              <div className="settings-surface"><div className="library-path-row"><div className="library-path"><span>当前位置</span><strong>{libraryRoot || "尚未设置"}</strong></div><button className="btn-secondary" onClick={chooseLibraryRoot}>浏览更改</button></div>{newLibraryRoot !== libraryRoot && <div className="library-migration-panel"><div className="library-new-path"><span>新位置</span><strong>{newLibraryRoot}</strong></div><div className="migration-choice-list"><label className={`migration-choice${migrationMode === "copy" ? " active" : ""}`}><input type="radio" checked={migrationMode === "copy"} onChange={() => setMigrationMode("copy")} /><span><strong>安全复制</strong><small>保留旧目录</small></span></label><label className={`migration-choice${migrationMode === "move" ? " active" : ""}`}><input type="radio" checked={migrationMode === "move"} onChange={() => setMigrationMode("move")} /><span><strong>剪切移动</strong><small>成功后删除旧文件</small></span></label></div><div className="migration-actions"><button className="btn-secondary btn-small" onClick={() => setNewLibraryRoot(libraryRoot)}>取消</button><button className="btn-primary btn-small" onClick={migrateLibrary} disabled={migrating}>{migrating ? "迁移中…" : "确认迁移"}</button></div></div>}</div>
            </section>}

            {activeTab === "appearance" && <section className="settings-section">
              <div className="settings-page-heading"><h3>外观</h3><p>选择 PaperArk 的界面显示方式</p></div>
              <div className="appearance-options"><button className={`appearance-option${theme === "light" ? " active" : ""}`} onClick={() => setTheme("light")}><span className="appearance-icon">☀️</span><span><strong>浅色模式</strong><small>明亮、清晰</small></span></button><button className={`appearance-option${theme === "dark" ? " active" : ""}`} onClick={() => setTheme("dark")}><span className="appearance-icon">🌙</span><span><strong>深色模式</strong><small>适合低光环境</small></span></button></div>
            </section>}
          </main>
        </div>
      </div>
    </div>
  );
}
