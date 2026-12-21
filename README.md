# ResearchOS 插件市场

在 [ResearchOS](https://github.com/hk9992221/ResearchOS) 中打开「插件 → 发现」，点击插件查看使用说明和权限，选择「安装」。安装后可以在「已安装 → 详情」离线阅读说明。脚本插件需要本机 Node.js。

| 插件 | 版本 | 功能 |
| --- | --- | --- |
| [项目资源库](plugins/asset-repo/) | 1.0.1 | 追踪多个目录的文件变化，保存版本快照，按日期汇总实验进展。 |
| [论文阅读器增强](plugins/reader-plus/) | 1.0.0 | 在 PDF 和双语阅读中保存摘录、复习卡片并生成笔记。 |
| [知识图谱与研究分析](plugins/research-graph/) | 1.0.0 | 沿文献、笔记和实验的关联追溯证据，查看支持与反对意见。 |
| [论文雷达](plugins/research-radar/) | 1.2.1 | 用 AI 起草检索式或手动检索。每天优先选读完整命中的论文，空位按相关性补选，并标明匹配依据。 |

## ResearchOS 2.0.0

如果「发现」页为空，请打开「插件 → 源设置」，将下方的「源地址」设为以下地址，保存后点击「刷新」。如需保留自定义源，也可以单独添加这个源。

```text
https://raw.githubusercontent.com/hk9992221/researchos-plugin-registrmain/main/registry.json
```

已安装更高版本号的本地开发版时，客户端不会自动降级。已有插件可继续使用。切换前请先备份插件数据。

## Install in ResearchOS

Open **Plugins → Discover** to review permissions and install a plugin. If the catalog is empty in ResearchOS 2.0.0, set the registry URL to the address above, save, and refresh. Script plugins require Node.js.

## Maintain the catalog

The [plugin sources](plugins/) and [registry](registry.json) live in Git. Installable packages and their SHA-256 checksums are built from tagged source by [GitHub Actions](.github/workflows/publish.yml) and stored in [Releases](https://github.com/hk9992221/researchos-plugin-registrmain/releases).

1. Update the manifest of each plugin in the release. Run `python3 scripts/package-plugins.py v1.0.1` with the intended tag and check the package list in `dist/SHA256SUMS.txt`. Only plugins whose versions match the tag are packaged.
2. Push a new version tag for the reviewed commit. The workflow stops if no manifest matches the tag and never overwrites a release.
3. After the workflow succeeds, update the catalog with the release URLs, the SHA-256 values, permissions, and README links for that tag. Run `node scripts/validate-registry.mjs --verify-downloads` before pushing the catalog.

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
