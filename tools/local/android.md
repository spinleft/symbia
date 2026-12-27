# Symbia 的 Android 联调

在 Windows x64 的 PowerShell 7.4 或更新版本中，从仓库根目录运行。安装脚本下载 Eclipse Temurin JDK 21、Android Platform 36、Build Tools 36.0.0 和 ADB。默认再下载 Android Emulator 及 Android 15 x86_64 系统镜像。工具、设备数据和日志都在当前工作树的 `.data/android/`。无需 Android Studio 或 Gradle。

先阅读 [Android SDK 许可协议](https://developer.android.com/studio/terms)。同意后运行以下命令。仅使用已授权的手机时，可为安装命令加上 `-DeviceOnly`。

```powershell
./tools/local/android-install.ps1 -AcceptSdkLicense
```

## 联调

安装 NSH 工具链并启动本机 4174 后端后，运行以下命令。它会启动或复用 4175 联调服务、模拟器和 NSH Android 开发进程。三端一起预览时改用 `./tools/local/nsh.ps1 Start`。

```powershell
./tools/local/nsh.ps1 Android
./tools/local/nsh.ps1 Status
```

脚本调用 `./tools/local/android.ps1 Start` 复用或启动 `Symbia_API_35` 模拟器，并通过 ADB 将设备的 `127.0.0.1:4175` 转发到电脑同一端口。NSH 另外转发自己的热更新端口 8813。无需把开发服务器绑定到局域网。运行 `./tools/local/android.ps1 Stop` 可关闭专用模拟器并保留设备数据。需要在新终端单独运行 ADB 时，执行 `./tools/local/android.ps1 Env` 即可设置当前终端的 `JAVA_HOME`、`ANDROID_HOME`、`ANDROID_SERIAL` 和 `PATH`。

## 使用手机

用 USB 连接手机，启用 USB 调试并在手机上确认电脑授权。运行 `./tools/local/android.ps1 Status` 查看序列号，启动时改用 `./tools/local/nsh.ps1 Android -Device <序列号>`。断开 USB 后需重新转发端口。

## 排查

- 模拟器未启动时，检查 `.data/android/emulator.log` 和 `.data/android/emulator-error.log`，用 `./.data/android/sdk/emulator/emulator.exe -accel-check` 核实硬件加速。参见 [Android 官方加速设置](https://developer.android.com/studio/run/emulator-acceleration)。
- 设备在线但请求失败时，检查 `adb -s $env:ANDROID_SERIAL reverse --list` 是否含 `tcp:4175 tcp:4175`，再确认电脑能访问 4175。`Start` 会保留其他程序的端口映射。
- [NSH 的 Android 开发构建](https://nsh.dev/docs/android/)采用调试签名，仅供本地测试。启动时指定 `--device`，可避免把调试应用装到其他已连接的设备上。
