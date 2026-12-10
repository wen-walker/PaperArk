import { useState } from "react";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { open } from "@tauri-apps/plugin-dialog";

interface Props {
  onInitialized: (libraryRoot: string, mineruKey?: string, deepseekKey?: string) => void;
}

export function WelcomeDialog({ onInitialized }: Props) {
  const [step, setStep] = useState(0);
  const [libraryRoot, setLibraryRoot] = useState("");
  const [mineruKey, setMineruKey] = useState("");
  const [deepseekKey, setDeepseekKey] = useState("");
  const [initializing, setInitializing] = useState(false);
  const [error, setError] = useState("");

  const handleSelectFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择文献库根目录",
      });
      if (selected && typeof selected === "string") {
        setLibraryRoot(selected);
      }
    } catch { /* ignore */ }
  };

  const handleFinish = async () => {
    if (!libraryRoot) {
      setError("请先选择文献库根目录");
      return;
    }
    setInitializing(true);
    setError("");
    try {
      await onInitialized(
        libraryRoot,
        mineruKey || undefined,
        deepseekKey || undefined,
      );
    } catch (e) {
      setError(`初始化失败: ${e}`);
      setInitializing(false);
    }
  };

  return (
    <div className="welcome-overlay">
      <div className="welcome-dialog">
        <div className="welcome-header">
          <h1>📄 PaperArk</h1>
          <p className="welcome-subtitle">本地优先的学术文献阅读工具</p>
        </div>

        <div className="welcome-steps">
          <div className={`step-indicator ${step >= 0 ? "active" : ""}`}>
            <span className="step-number">1</span>
            <span className="step-label">选择文献库</span>
          </div>
          <div className="step-line" />
          <div className={`step-indicator ${step >= 1 ? "active" : ""}`}>
            <span className="step-number">2</span>
            <span className="step-label">API Key</span>
          </div>
          <div className="step-line" />
          <div className={`step-indicator ${step >= 2 ? "active" : ""}`}>
            <span className="step-number">3</span>
            <span className="step-label">开始使用</span>
          </div>
        </div>

        <div className="welcome-content">
          {step === 0 && (
            <div className="welcome-step-content">
              <h3>选择文献库存储位置</h3>
              <p>所有文献 PDF、提取缓存和数据库将保存在此目录中。</p>
              <div className="folder-selector">
                <input
                  type="text"
                  value={libraryRoot}
                  placeholder="点击右侧按钮选择文件夹..."
                  readOnly
                  onClick={handleSelectFolder}
                />
                <button onClick={handleSelectFolder} className="btn-secondary">
                  浏览...
                </button>
              </div>
              {libraryRoot && (
                <p className="path-preview">
                  将在 <code>{libraryRoot}</code> 中创建文献库
                </p>
              )}
              <div className="step-actions">
                <span />
                <button
                  onClick={() => setStep(1)}
                  disabled={!libraryRoot}
                  className="btn-primary"
                >
                  下一步
                </button>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="welcome-step-content">
              <h3>配置 API Key（可跳过）</h3>
              <p>后续可在设置中补填或修改。</p>
              <div className="form-group">
                <label>MinerU API Key</label>
                <input
                  type="password"
                  value={mineruKey}
                  onChange={(e) => setMineruKey(e.target.value)}
                  placeholder="用于 PDF 全文提取，可跳过"
                />
                <a className="apikey-link" onClick={() => openUrl("https://mineru.net/apiManage/token")}>
                  🔗 获取 MinerU API Token
                </a>
              </div>
              <div className="form-group">
                <label>DeepSeek API Key</label>
                <input
                  type="password"
                  value={deepseekKey}
                  onChange={(e) => setDeepseekKey(e.target.value)}
                  placeholder="用于 AI 翻译，可跳过"
                />
                <a className="apikey-link" onClick={() => openUrl("https://platform.deepseek.com/api_keys")}>
                  🔗 获取 DeepSeek API Key
                </a>
              </div>
              <div className="step-actions">
                <button onClick={() => setStep(0)} className="btn-secondary">
                  上一步
                </button>
                <button onClick={() => setStep(2)} className="btn-primary">
                  下一步
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="welcome-step-content">
              <h3>准备就绪</h3>
              <div className="summary">
                <div className="summary-item">
                  <span className="summary-label">文献库位置</span>
                  <span className="summary-value">{libraryRoot}</span>
                </div>
                <div className="summary-item">
                  <span className="summary-label">MinerU</span>
                  <span className="summary-value">
                    {mineruKey ? "已配置 ✓" : "未配置（可后续添加）"}
                  </span>
                </div>
                <div className="summary-item">
                  <span className="summary-label">DeepSeek</span>
                  <span className="summary-value">
                    {deepseekKey ? "已配置 ✓" : "未配置（可后续添加）"}
                  </span>
                </div>
              </div>
              {error && <p className="error-message">{error}</p>}
              <div className="step-actions">
                <button onClick={() => setStep(1)} className="btn-secondary">
                  上一步
                </button>
                <button
                  onClick={handleFinish}
                  disabled={initializing}
                  className="btn-primary"
                >
                  {initializing ? "正在初始化..." : "开始使用 PaperArk"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
