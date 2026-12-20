# ResearchOS 插件市场

在 [ResearchOS](https://github.com/hk9992221/ResearchOS) 的「插件 → 发现」中浏览插件，点击详情查看说明和权限，选择安装。也可以下载下表中的 ZIP，在插件页选择「安装 zip」，无需解压。

| 插件与使用说明 | 版本 | 功能 | 下载 |
| --- | --- | --- | --- |
| [项目资源库](plugins/asset-repo/README.md) | 0.2.1 | 多目录变更追踪、版本快照、选择性提交与科研进展汇总。 | [ZIP](https://raw.githubusercontent.com/hk9992221/researchos-plugin-registrmain/ad1020f1c28c663f62b75325cd9514828a624e52/packages/org.researchos.asset-repo-0.2.1.zip) |
| [论文阅读器增强](plugins/reader-plus/README.md) | 1.0.1 | 在 PDF、原文、中文和对照阅读中整理摘录、书签与高亮，制作卡片、复习并生成笔记。AI 辅助需先确认。 | [ZIP](https://raw.githubusercontent.com/hk9992221/researchos-plugin-registrmain/ad1020f1c28c663f62b75325cd9514828a624e52/packages/org.researchos.reader-plus-1.0.1.zip) |
| [知识图谱与研究分析](plugins/research-graph/README.md) | 1.1.0 | 连接项目文献、笔记、想法与实验，追溯支持与反对证据，探索关联路径、研究空白与主题分布。 | [ZIP](https://raw.githubusercontent.com/hk9992221/researchos-plugin-registrmain/ad1020f1c28c663f62b75325cd9514828a624e52/packages/org.researchos.research-graph-1.1.0.zip) |

### ResearchOS 2.0.0

如果插件列表为空，请打开「插件 → 源设置」，将下方的「源地址」设为以下地址。保存后点击「刷新」，再打开「发现」。

```text
https://raw.githubusercontent.com/hk9992221/researchos-plugin-registrmain/main/registry.json
```

如需保留自定义源，可用「添加源」单独添加以上地址。三个插件均需要本机 Node.js。安装包包含 README，可在「已安装 → 详情」离线阅读。

## Install in ResearchOS

Open **Plugins → Discover** to review permissions and install a plugin. On ResearchOS 2.0.0, set the registry URL to the address above in the plugin source settings, save, and refresh. Alternatively, download an individual ZIP and install it from the Plugins page. Script plugins require Node.js.

## Maintain the catalog

The three plugins above live under [plugins/](plugins/). Build their ZIP files with PowerShell 7 from the repository root.

```powershell
./scripts/package-plugins.ps1
```

For an update, bump the manifest version, rebuild the ZIP, and commit the source and package first. Pin the download and README URLs in [registry.json](registry.json) to that commit, copy the new SHA-256 and permissions, then run the validator. Keep older versioned files intact.

## Submitting or Updating a Plugin

1. Host your plugin in your own GitHub repository with a valid `manifest.json` at the root.
2. Publish a GitHub Release containing `<plugin-id>-<version>.zip` (you can copy `templates/plugin-release.yml` into `.github/workflows/release.yml` to automate this on tag push).
3. Fork this repository and add (or update) your entry in `registry.json`:

```json
{
  "id": "org.example.my-plugin",
  "name": "My Plugin",
  "author": "Your Name",
  "description": "One-sentence summary of what the plugin does.",
  "tags": ["literature", "efficiency"],
  "repo": "owner/repo",
  "latestVersion": "1.0.0",
  "minApiVersion": 1,
  "downloadUrl": "https://github.com/owner/repo/releases/download/v1.0.0/org.example.my-plugin-1.0.0.zip",
  "sha256": "<64-char lowercase hex sha256 of the zip>",
  "permissions": ["notes.read"],
  "networkDomains": [],
  "readmeUrl": "https://raw.githubusercontent.com/owner/repo/main/README.md",
  "verified": false,
  "updatedAt": "2026-11-22T00:00:00.000Z"
}
```

4. Run local validation before opening a Pull Request:

```bash
node scripts/validate-registry.mjs
```

5. Open a PR to `main`. CI will validate the schema and verify that `downloadUrl` matches `sha256`.
