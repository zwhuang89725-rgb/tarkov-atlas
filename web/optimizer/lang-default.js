/* Atlas 内嵌：没存过语言就默认中文（用户在页面里切过语言后，localStorage 有值，尊重他的选择） */
try {
  if (!localStorage.getItem("lang")) localStorage.setItem("lang", "zh");
} catch (e) {}
