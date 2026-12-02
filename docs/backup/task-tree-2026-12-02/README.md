# 任务树（节点图）备份 — 2026-12-02

主公要求任务板块改成 tarkov.dev 那种表格排布，任务树暂时下架。这里保存完整源码，以后要恢复直接拷回去。

## 内容

| 文件 | 内容 |
|---|---|
| `taskChildren_taskTreeHtml_bindTaskTree.txt` | `taskChildren()` / `taskTreeHtml()` / `bindTaskTree()` / `goTaskFromTasks()` 四个函数，完整实现（纵向生长、商人横排、滚轮缩放、拖动平移、点商人名聚焦、低倍率色块 LOD） |
| `renderTraderBar.txt` | 任务页商人头像条（现在仍在用，单独存一份方便对照） |
| `css_task_tree.txt` | 旧缩进列表版任务树的样式 |
| `css_ttc.txt` | 节点图版任务树的样式（`.ttc-*`） |
| `index-button.txt` | 任务页工具条上的「任务树」按钮 |

## 恢复步骤

1. 把 `taskChildren_taskTreeHtml_bindTaskTree.txt` 的内容贴回 `web/app.js`，位置在 `/* ---------------- 任务页（局外） ---------------- */` 之前。
2. `css_ttc.txt` 贴回 `web/style.css` 末尾。
3. `index.html` 的任务工具条里加回 `<button class="chip" id="tv-tree" title="按前置关系展示任务链">任务树</button>`。
4. `bindUI()` 里恢复这段绑定（已从 app.js 删除）：

```js
const tvTree = document.getElementById("tv-tree");
if (tvTree) {
  const sync = () => {
    tvTree.classList.toggle("on", S.tvTree);
    tvTree.textContent = S.tvTree ? "列表视图" : "任务树";
  };
  sync();
  tvTree.onclick = () => {
    S.tvTree = !S.tvTree;
    localStorage.setItem("atlas_tv_tree", S.tvTree ? "1" : "0");
    sync();
    renderTasksView();
  };
}
```

5. `renderTasksView()` 开头恢复：

```js
if (S.tvTree) {
  body.innerHTML = taskTreeHtml(list, cur);
  bindTaskTree(body);
  return;
}
```

6. `S` 状态里恢复 `tvTree: localStorage.getItem("atlas_tv_tree") === "1",`。

## 依赖

- `taskChildren()` 是任务前置图的反向索引（谁解锁谁），依赖 `t.req`（build 时由 tarkov.dev 的 taskRequirements + eftarkov 补充合并而来）。
- `taskPts()` / `onMap()` 用于显示"本图 N 个点位"。
