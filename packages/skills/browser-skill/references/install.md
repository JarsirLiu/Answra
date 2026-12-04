# 安装与连接（AI 全包，用户零命令）

原则：**真实浏览器，不引入 Docker、容器或任何虚拟化概念；用户不敲命令、不配 PATH、不需要知道 daemon 是什么。** 除了「点扩展的添加到浏览器」和「打开 Local connection 开关」必须由用户手动完成（浏览器安全限制），其余全部由 AI 用 shell 工具执行。

## 0. 先检查是否已安装

Windows（PowerShell 5.1）：

```powershell
$dir = Join-Path $env:LOCALAPPDATA "Answra\bsk"
$bsk = Get-ChildItem -Path $dir -Recurse -Filter "bsk.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($bsk) { & $bsk.FullName --version }
```

macOS / Linux：

```sh
[ -x "$HOME/.local/bin/bsk" ] && "$HOME/.local/bin/bsk" --version
```

已经能输出版本就直接用这个绝对路径，不要重复下载/安装；只有找不到或版本命令失败时才进入第 1 步。

## 1. 下载并安装 bsk CLI

国内镜像（腾讯云 COS，优先；GitHub Release 作为回退）：

| 平台 | `version.json` key | 下载地址 |
| --- | --- | --- |
| Windows x64 | `windows-x64` | `https://mmsprxiaoweicos-1258344707.cos.ap-shanghai.myqcloud.com/chatbot/deepsearch/downloads/browserskill/stable/bsk-windows-x64.zip` |
| macOS Apple Silicon | `darwin-arm64` | `.../bsk-macos-arm64.tar.gz` |
| macOS Intel | `darwin-x64` | `.../bsk-macos-intel.tar.gz` |
| Linux x64 | `linux-x64` | `.../bsk-linux-x64.tar.gz` |
| Linux ARM64 | `linux-arm64` | `.../bsk-linux-arm64.tar.gz` |
| 版本清单 | — | `.../version.json` |

注意 key 与镜像文件名并不一一对应（`darwin-x64` → `bsk-macos-intel.tar.gz`），校验时按 key 读哈希、按镜像名下载，不要拿 key 拼文件名。

（`...` 同上，完整前缀为 `https://mmsprxiaoweicos-1258344707.cos.ap-shanghai.myqcloud.com/chatbot/deepsearch/downloads/browserskill/stable/`）

镜像是官方发布资产的同源拷贝，`version.json` 的 `assets` 已给出每个平台的 `sha256`，**下载后必须校验，不匹配就停止**。实测 Windows x64 镜像哈希与官方 `version.json` 清单一致。注意清单与镜像同源：校验能挡住下载损坏或中断，不能防住源本身被替换。

### Windows（PowerShell 5.1）

用绝对路径调用二进制，**不要要求用户改 PATH 或重启 agent**：

```powershell
$base = "https://mmsprxiaoweicos-1258344707.cos.ap-shanghai.myqcloud.com/chatbot/deepsearch/downloads/browserskill/stable"
$expected = (Invoke-RestMethod -Uri "$base/version.json").assets.'windows-x64'.sha256
$dir = Join-Path $env:LOCALAPPDATA "Answra\bsk"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$zip = Join-Path $env:TEMP "bsk-windows-x64.zip"
Invoke-WebRequest -Uri "$base/bsk-windows-x64.zip" -OutFile $zip
if ((Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower() -ne $expected.ToLower()) { throw "SHA256 不匹配，停止安装" }
Expand-Archive -Path $zip -DestinationPath $dir -Force
$bsk = Get-ChildItem -Path $dir -Recurse -Filter "bsk.exe" | Select-Object -First 1
& $bsk.FullName --version
```

记下 `$bsk.FullName`，后续所有命令都用这个绝对路径。

### macOS / Linux

```sh
base="https://mmsprxiaoweicos-1258344707.cos.ap-shanghai.myqcloud.com/chatbot/deepsearch/downloads/browserskill/stable"

# key 与镜像文件名不成一一对应，按平台显式映射，不要拿 key 拼文件名。
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64|Darwin-aarch64) key=darwin-arm64; asset=bsk-macos-arm64.tar.gz ;;
  Darwin-x86_64)               key=darwin-x64;   asset=bsk-macos-intel.tar.gz ;;
  Linux-x86_64)                key=linux-x64;    asset=bsk-linux-x64.tar.gz ;;
  Linux-aarch64|Linux-arm64)   key=linux-arm64;  asset=bsk-linux-arm64.tar.gz ;;
  *) echo "未支持的平台，停止安装" >&2; exit 1 ;;
esac

curl -fsSL "$base/version.json" -o /tmp/bsk-version.json
expected=$(awk -v k="$key" '
  index($0, "\"" k "\"") { found = 1; next }
  found && /sha256/ { v = $2; gsub(/[^0-9a-fA-F]/, "", v); print tolower(v); exit }
' /tmp/bsk-version.json)
[ -n "$expected" ] || { echo "无法从 version.json 读出 $key 的 sha256，停止安装" >&2; exit 1; }

archive=/tmp/bsk-$key.tar.gz
curl -fsSL "$base/$asset" -o "$archive"
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$archive" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "$archive" | awk '{print $1}')
else
  echo "缺少 sha256sum / shasum，停止安装" >&2; exit 1
fi
[ "$expected" = "$actual" ] || { echo "SHA256 不匹配：expected=$expected actual=$actual，停止安装" >&2; exit 1; }

mkdir -p "$HOME/.local/bin"
tar -xzf "$archive" -C "$HOME/.local/bin"
"$HOME/.local/bin/bsk" --version
```

同样用绝对路径调用，不要求用户改 PATH。

## 2. 安装浏览器扩展与连接（唯二需要用户动手的步骤）

AI 把**直达链接**给用户，用户点开就是扩展详情页，直接点「添加到 Chrome / 获取」并确认即可，**不需要自己去商店里搜**。链接是商店条目的固定 URL，不要让用户搜索关键词：

- Chrome：https://chromewebstore.google.com/detail/hhcmgoofomhgciiibhipgmgkgnoenaoi
- Edge：https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg

**关键：明确告诉用户「请在你的 Chrome / Edge 里打开这个链接，不要用 Answra 的内置浮窗打开」。** 内置浮窗不是用户的真实浏览器，在那里点添加会装错地方，也会让后面的真实浏览器链路失效。如果链接在浮窗里打开了，让用户把链接复制到自己的 Chrome / Edge 地址栏再打开，不要在该页面点安装。

要求 Chrome / Edge 基于 Chromium 125 或更新版本。其他 Chromium 浏览器可能可用但不保证兼容。

安装后请用户在扩展弹窗里**启用 Local connection**，等待显示 **Connected**。未配对也能用，但会显示身份警告；首次接入不要主动要求配对链接，避免增加用户心智负担。用户主动要求更强身份验证时再执行 `<bsk> daemon pair`。

## 3. 验证

全部用绝对路径调用：

```powershell
& <bsk绝对路径> --version
& <bsk绝对路径> status
& <bsk绝对路径> doctor
& <bsk绝对路径> browsers --json
```

预期：版本正常、daemon 可访问、扩展 Connected、doctor 无 `fail`、列表里有目标浏览器实例。

- 只有 `extension connected` 失败 → 通常说明扩展还没装或没连，回到第 2 步，不要重复安装 CLI。
- `bsk` 找不到 → 检查实际解压路径，不要往猜测目录重复安装，也不要用 `sudo`。
- 下载/校验失败 → 保留实际错误和 URL 并停止；确认镜像损坏时才改用 `version.json` 里的官方 URL 下载，且**同样校验 SHA256**，不要跳过验证强行安装或静默换源。

## 4. 后续使用

每次任务前检查 `<bsk> doctor`（无 fail）；任务结束 `<bsk> close <session_id>`。无需用户维护任何东西。
