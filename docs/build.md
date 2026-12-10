# 打包流程

## 前置要求

| 依赖 | 版本要求 | 用途 |
|------|----------|------|
| Node.js | 20+ | 构建前端 |
| Rust | 1.77+ | 编译后端 |
| Windows 10+ | — | 自带 WebView2 运行时 |
| Visual Studio Build Tools | 2022 | C++ 链接器（`link.exe`），Rust 编译必需 |

> 如果编译时提示 `link.exe` 找不到，需要安装 Visual Studio Build Tools 并选择「使用 C++ 的桌面开发」工作负载。

---

## 标准打包（推荐）

整个过程分三个阶段，**必须严格按顺序执行**。

### 阶段一：准备环境

```powershell
# 进入项目根目录
cd E:\PaperArk

# （可选）如果遇到 SSL 证书吊销检查超时错误：
#     error: SSL connect error (CRYPT_E_REVOCATION_OFFLINE)
# 设置此环境变量跳过证书吊销检查：
$env:CARGO_HTTP_CHECK_REVOKE = "false"
```

### 阶段二：构建前端

```powershell
npm run build
```

这个命令内部执行 `tsc -b && vite build`：

1. **`tsc -b`** — TypeScript 类型检查，确保前端代码无类型错误
2. **`vite build`** — 打包前端资源（HTML、JS、CSS、字体、图片），输出到 `dist/` 目录

**产物：** `dist/index.html` + `dist/assets/`（约 60+ 个文件，含 KaTeX 字体）

### 阶段三：编译 Rust 后端（关键步骤）

```powershell
# （可选）清理之前的构建缓存（会删除 10G+ 编译中间文件，不影响 dist/）
# 与 npm run build 无先后关系，可放在阶段二之前或之后
cargo clean --manifest-path src-tauri/Cargo.toml

# 编译 Release 版本
cargo build --release --manifest-path src-tauri/Cargo.toml
```

**三步之间的依赖关系：**

```
npm run build ────────┐
                      ▼
cargo clean ───┐──→ cargo build --release
（可选的）    （互不影响）
```

- `npm run build` 和 `cargo clean` **互不依赖**，谁先谁后都可以
- `npm run build` **必须早于** `cargo build --release`，否则前端资源没生成，EXE 白屏
- `cargo clean` 和 `cargo build --release` 是正常的前后关系（先清理，再编译），但 clean 是可选的

**`cargo build --release` 实际做了三件事：**

1. **`build.rs` 执行 `tauri_build::build()`**（在 Rust 编译之前运行）：
   - 读取 `tauri.conf.json` 中的 `productName`、`version`、`bundle.copyright` 等字段
   - 生成 Windows 资源文件（`.rc`），包含：
     - VERSIONINFO：文件版本、产品版本、公司名、版权声明
     - 图标资源：将 `icons/` 目录下的图标嵌入 EXE
   - 将 `dist/` 目录下的所有前端文件编码为 Rust 源码，编译进可执行文件
2. **Rust 编译器编译** 所有 `src/` 下的源代码
3. **链接器生成** `paperark.exe`

**为什么必须先构建前端？**

```
错误顺序：cargo build → 生成 EXE（无前端） → npm run build
正确顺序：npm run build → dist/ → cargo build → build.rs 嵌入 dist/ → 完整 EXE
```

如果 `dist/` 不存在或内容陈旧，EXE 里嵌入的是空前端，打开会**白屏闪退**。

---

## 获取产物

编译完成后，可执行文件位于：

```
src-tauri/target/release/paperark.exe
```

直接复制此文件到\release/PaperArk/paperark.exe即可使用，**不依赖其他 DLL**。

> 项目 Cargo.toml 配置了 `crate-type = ["staticlib", "cdylib", "rlib"]`，但二进制已静态链接所有代码，`app_lib.dll` 仅供 FFI 场景使用，运行时不需要。

---

## 验证产物

### 检查版本信息

```powershell
(Get-Item src-tauri/target/release/paperark.exe).VersionInfo | Select-Object *
```

正常输出应包含：

```
FileVersionRaw    : 0.1.2.0
ProductVersionRaw : 0.1.2.0
FileDescription   : PaperArk
ProductName       : PaperArk
LegalCopyright    : Copyright (C) 2026 PaperArk
```

如果 `FileVersionRaw` 是 `0.0.0.0`，说明版本资源未嵌入，需要检查 `tauri.conf.json` 的 `version` 和 `bundle` 配置。

### 本地运行测试

```powershell
Start-Process -FilePath "src-tauri/target/release/paperark.exe" -NoNewWindow
```

观察控制台输出。正常启动会打印：

```
[PaperArk] Migration: deleted column already exists
[PaperArk] Migration: reading_status already exists
...
```

如果没有任何输出就退出，可能是缺少 WebView2 运行时。

---

## 常见问题

### 打开 EXE 白屏 / 闪退

**原因：** `dist/` 不存在或内容陈旧，Rust 编译时嵌入了空的前端。

**解决：**
```powershell
npm run build                                 # 重新生成前端
cargo build --release --manifest-path src-tauri/Cargo.toml   # 重新编译
```

### 编译时 SSL 证书错误

**错误信息：**
```
CRYPT_E_REVOCATION_OFFLINE (0x80092013)
```

**原因：** 这台机器的网络无法访问证书吊销服务器。

**解决：** 设置环境变量跳过证书吊销检查：
```powershell
$env:CARGO_HTTP_CHECK_REVOKE = "false"
cargo build --release --manifest-path src-tauri/Cargo.toml
```

### 被 SmartScreen 拦截

**现象：** 双击后弹窗 "Microsoft Defender SmartScreen 阻止了无法识别的应用启动"

**原因：** 没有数字签名，Windows 对所有未知发布者的 EXE 都会弹出此提示。

**解决：** 点击 **更多信息 → 仍要运行** 即可。只在首次运行时弹出。

### 被 Windows Defender 删除（检测为病毒/垃圾软件）

**现象：** 第一次能打开，过一会儿 EXE 被自动删除。

**原因：** Rust 编译的原生 EXE 容易被 Defender 启发式扫描误报，尤其是当：

- 缺少版本信息（FileVersion = 0.0.0.0）
- 没有公司名和版权声明
- 没有数字签名

EXE 中已通过 `tauri.conf.json` 配置了完整元数据（`version`、`copyright`、`shortDescription`），编译时会写入 VERSIONINFO 资源，可**降低误报概率**，但无法完全避免。

**彻底解决方案（三选一）：**

| 方案 | 成本 | 效果 | 说明 |
|------|------|------|------|
| 向 Microsoft 提交误报申诉 | 免费 | 1-2 天生效 | 访问 https://www.microsoft.com/en-us/wdsi/filesubmission，上传 EXE 并选择 "False positive" |
| 购买代码签名证书 | ~$200-300/年 | 立即生效 | 签名后 EXE 带有可信发布者信息，不再被拦截 |
| Windows Defender 排除项 | 免费 | 立即生效 | `设置 → 隐私和安全性 → Windows 安全中心 → 病毒和威胁防护 → 管理设置 → 排除项`，添加 EXE 所在目录 |

### 构建缓存过大

**现象：** 项目目录占用 10G+ 空间。

**原因：** `src-tauri/target/` 下积攒了多次构建的中间产物：
- `debug/` — 开发构建（~7G）
- `release/` — 发布构建（~3.5G）

**解决：**
```powershell
cargo clean --manifest-path src-tauri/Cargo.toml
```

清理后首次构建会重新编译所有依赖，耗时约 5-8 分钟（取决于网络和 CPU）。

---

## 为什么不用 `npx tauri build`

```powershell
# 不推荐使用：
npx tauri build
```

`npx tauri build` 在 Rust 编译完成后会额外执行两个步骤：

1. **Patching 阶段** — 修改已生成的 EXE，写入 NSIS 打包类型信息
2. **Bundler 阶段** — 下载 NSIS 工具并创建安装包（`PaperArk_*_x64-setup.exe`）

**风险：** 如果 bundler 阶段网络中断（NSIS 下载失败），而 patching 已经修改了 EXE，最终产物会被破坏，表现为**白屏闪退**。

这就是为什么两次打包中，第一次用 `npx tauri build` 产生了损坏的 EXE，第二次用 `cargo build --release` 生成的是正常 EXE。

---

## 快速参考（完整命令序列）

```powershell
# 1. 设置环境（仅网络有问题时需要）
$env:CARGO_HTTP_CHECK_REVOKE = "false"

# 2. 构建前端
npm run build

# 3. 编译 Rust 后端（必须先有 npm run build，否则白屏）
cargo build --release --manifest-path src-tauri/Cargo.toml

# 4. 获取产物到 release 目录
Copy-Item src-tauri/target/release/paperark.exe release/PaperArk/ -Force
```
