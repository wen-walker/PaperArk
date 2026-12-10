import { useAppState } from "./hooks/useAppState";
import { useTheme } from "./hooks/useTheme";
import { WelcomeDialog } from "./components/dialogs/WelcomeDialog";
import { MainLayout } from "./components/layout/MainLayout";
import { ReaderView } from "./components/reader/ReaderView";

export default function App() {
  const state = useAppState();
  useTheme();

  if (state.view.kind === "loading") {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <p>PaperArk 启动中...</p>
      </div>
    );
  }

  if (state.view.kind === "welcome") {
    return <WelcomeDialog onInitialized={state.handleInitialized} />;
  }

  if (state.view.kind === "reader") {
    return (
      <ReaderView
        paper={state.view.paper}
        onClose={state.closeReader}
        onSwitchPaper={state.switchReaderPaper}
      />
    );
  }

  return <MainLayout {...state} />;
}
