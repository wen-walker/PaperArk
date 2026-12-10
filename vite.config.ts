import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),

    // 移除 script/link 标签上的 crossorigin 属性。
    // Tauri 2 release 模式通过 tauri:// 自定义协议提供前端资源，
    // WebView2 将 tauri:// 的源视为 opaque。crossorigin 属性会触发
    // CORS 检查，导致模块脚本加载失败 → 白屏闪退。
    {
      name: "remove-crossorigin",
      transformIndexHtml(html) {
        return html.replace(/\s+crossorigin(=["'][^"']*["'])?/gi, "");
      },
    },
  ],

  // prevent vite from obscuring rust errors
  clearScreen: false,

  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
