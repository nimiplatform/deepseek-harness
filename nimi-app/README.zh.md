---
description: "使用 Nimi Home 开发 DSH 桌面应用和网页端。"
kind: package-reference
---

# Nimi DSH

[English](README.md) | 中文

仓库根目录负责 Electron 桌面、插件工作区和 RunAsNode 工作进程。本目录负责 Nimi 清单、独立设置窗口、网页端和打包命令。使用方法和数据处理见[英文介绍](NIMI_APP.md)或[中文介绍](NIMI_APP.zh-CN.md)。

## 开发

使用项目指定的 Node 和 pnpm 版本，在仓库根目录和 `nimi-app` 各执行一次 `pnpm install --frozen-lockfile`。桌面端使用 Electron 的 `--expose-internals` 参数启动工作进程。开发环境与成品共用同一补丁，直接使用该运行环境公开的模块加载器。

在 Nimi Home 中打开开发者模式。在本目录运行 `pnpm dev` 启动受监督的桌面应用，或运行 `pnpm dev:web` 启动网页端。要继续使用已有的桌面开发注册，先执行 `pnpm exec nimi-app dev --list-registrations`，再执行 `pnpm exec nimi-app dev --shell electron --resume <selector>`。

在桌面工作区选择「设置 → 模型配置 → 打开 Nimi 设置」。独立窗口会展开 App Shell 模型抽屉，点击窗口边缘的 Nimi 按钮可再次展开。网页端在会话窗口使用同一按钮。桌面工作区从已认证的工作进程加载插件脚本，插件页面与设置窗口的宿主接口相互隔离。

输入区的模型选择器用于当前会话。点击采用更改后，工作进程读取并记住当前模型配置的版本，再返回确认。读取失败时保留上次选择。此后若配置再次变化，发送下一条消息前需要重新确认。宿主在每一步解析推理强度，未指定时沿用所选模型的默认值。适配器把每次文本请求限制在 128 条消息和 1 MiB 以内。导入的公开回答和配对工具结果可以进入下一次请求，私有推理记录仅供原路线使用。

退出账号会关闭该账号的工作区和文件预览，并停止工作进程。重新打开同一开发注册后，应用恢复当前登录账号的历史记录。工作文件保留在选定的项目目录。

Nimi 集成插件能在授权前发现文件操作，读取公开的参数定义和文件传递方向。检查文件时，工作进程按从 1 开始的序号，选择当前会话最近一批文件附件中的原始副本。桌面宿主校验获准的副本并分配应用资产。返回的报告以新 PNG 文件保存在同一工作区。回执和临时引用受当前会话生命周期及提供方有效期限制。发现、调用和查询回执沿用现有集成工具。

## 验证与打包

变更清单后依次运行 `pnpm exec nimi-app sync`、`pnpm exec nimi-app check --production` 和 `pnpm exec nimi-app check --storefront --production`。用 `pnpm run test:app` 验证桌面适配，用 `pnpm run build:web:release` 构建网页端。

执行 `pnpm exec nimi-app build --target <target>` 和 `pnpm exec nimi-app pack --target <target> --production`，目标为 `windows-x86_64` 或 `macos-aarch64`。桌面构建会在打包前检查工作进程的原生依赖。在 Nimi Home 中导入本地包，用测试工作区核验账号切换、模型选择、文件访问和工具审批。
