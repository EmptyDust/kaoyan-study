const state = { questions: [], allQuestions: [], catalog: null, session: null, index: 0, changingSession: false, sources: [], markedQuestions: new Set(), pendingMarks: new Set(), marksOnly: false, timer: null, timerOffsetMs: 0, timerBusy: false, timerCollapsed: false, submitting: false };
const timerCollapsedKey = "kaoyan.exam.timerCollapsed.v1";
try { state.timerCollapsed = localStorage.getItem(timerCollapsedKey) === "true"; } catch {}
const $ = (id) => document.getElementById(id);
const subjectNames = { math1: "数学一", math2: "数学二", math3: "数学三", english1: "英语一", english2: "英语二", politics: "政治", "408": "408", other: "其他" };
const sessionControlsSelector = "#practice-view button, #practice-view select, #practice-view textarea, #practice-view input, #new-session, #paper-select, #open-paper-library, #paper-library-dialog button, #paper-library-dialog input, #paper-library-dialog select";
const paperLibrary = { entries: [], subject: "全部", type: "全部类型", query: "", page: 0, pageSize: 5, selectedPaper: null };
const markdown = window.markdownit({ html: false, breaks: true, linkify: false })
  .use(window.texmath, { engine: window.katex, delimiters: ["dollars", "brackets"], katexOptions: { trust: false, throwOnError: false, strict: "warn", maxExpand: 1000 } });

async function api(path, body) {
  const response = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed: ${response.status}`);
  return result;
}
function q() { return state.questions[state.index]; }
function questionNumber(item, index) {
  if (item.exam.question_number) return item.exam.question_number;
  const numberedId = item.exam.subject === "408" && item.id.match(/-(\d{2})$/);
  return numberedId ? Number(numberedId[1]) : index + 1;
}
function paperSection(item) {
  if (item.exam.subject === "408") {
    return item.prompt.blocks.some(block => block.type === "choice") ? "一、单项选择题" : "二、综合应用题";
  }
  return item.exam.section || subjectNames[item.exam.subject] || item.exam.subject;
}
function responseFor(question) { return state.session?.responses?.[question.id] || {}; }
function hasResponse(question) {
  const response = responseFor(question);
  return Boolean((response.text || "").trim() || (response.selected_option_ids || []).length
    || (response.images || []).length || state.session?.uploads?.some(item => item.question_id === question.id));
}
function stripMarkdown(value) {
  return markdown.renderInline(String(value ?? ""));
}
function renderChart(block) {
  if (block.chart_type !== "bar") return `<div class="chart-wrap"><div class="chart-title">${block.caption || ""}</div><table><thead><tr>${block.columns.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${block.rows.map(r => `<tr>${r.map(c => `<td>${c ?? ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const numeric = block.rows.flatMap(row => row.slice(1).map(Number));
  const max = Math.max(...numeric, 1);
  const palette = ["#83ad98", "#d9a363", "#7197aa", "#bd7c68", "#9b9d69"];
  return `<div class="chart-wrap"><div class="chart-title">${block.caption || ""} ${block.unit ? `(${block.unit})` : ""}</div>${block.rows.map(row => `<div class="chart-row"><span>${row[0]}</span><div class="bar-pair">${row.slice(1).map((value, i) => `<span class="bar" style="width:${Number(value) / max * 100}%;background:${palette[i % palette.length]}" title="${value}"></span>`).join("")}</div></div>`).join("")}<div class="bar-legend">${block.columns.slice(1).map((label, i) => `<span><i class="legend-swatch" style="background:${palette[i % palette.length]}"></i>${label}</span>`).join("")}</div></div>`;
}
function renderBlock(block) {
  if (block.type === "markdown") return `<div class="markdown-content">${markdown.render(block.content)}</div>`;
  if (block.type === "image") return `<figure><a class="question-image-link" href="${encodeURI(block.src)}" target="_blank" rel="noopener" title="打开原尺寸题图"><img class="question-image" loading="lazy" src="${encodeURI(block.src)}" alt="${block.alt}"></a><figcaption class="muted">${block.caption || ""}</figcaption></figure>`;
  if (block.type === "table") return `<div style="overflow:auto"><table>${block.caption ? `<caption>${stripMarkdown(block.caption)}</caption>` : ""}<thead><tr>${block.columns.map(c => `<th>${stripMarkdown(c)}</th>`).join("")}</tr></thead><tbody>${block.rows.map(r => `<tr>${r.map(c => `<td>${stripMarkdown(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  if (block.type === "chart") return renderChart(block);
  if (block.type === "choice") return `<div id="choice-options" class="choice-answer">${block.options.map(o => `<label class="option"><input type="${block.selection === "single" ? "radio" : "checkbox"}" name="choice" value="${o.id}"><span><strong>${o.id}.</strong> ${stripMarkdown(o.content)}</span></label>`).join("")}</div>`;
  return "";
}
function isWrongQuestion(id) {
  if (!state.session?.submitted) return false;
  const grade = state.session.grading?.find(item => item.question_id === id);
  return grade?.status === "auto_graded" && grade.score < grade.max_score
    && (grade.mode === "exact_text" || grade.selected_option_ids?.length > 0);
}
function updateProgress() {
  const filled = state.questions.filter(hasResponse).length;
  const currentRecord = [...$("session-select").options].find(option => option.value === state.session?.session_id);
  if (currentRecord) currentRecord.textContent = sessionLabel({ ...state.session, answered_count: filled });
  $("progress-fill").style.width = `${state.questions.length ? filled / state.questions.length * 100 : 0}%`;
  $("question-count").textContent = `${state.index + 1} / ${state.questions.length}`;
  const markedCount = state.questions.filter(item => state.markedQuestions.has(item.id)).length;
  $("marked-count").textContent = `已标记 ${markedCount} 题`;
  $("marks-only").setAttribute("aria-pressed", String(state.marksOnly));
  $("marks-only").textContent = state.marksOnly ? "显示全部" : "只看标记";
  const marked = state.markedQuestions.has(q()?.id);
  $("mark-question").setAttribute("aria-pressed", String(marked));
  $("mark-question").textContent = marked ? "★ 已标记" : "☆ 标记不熟练";
  $("mark-question").title = marked ? "取消本题的不熟练标记" : "标记为不熟练，方便后续复习";
  $("mark-question").disabled = state.changingSession || state.submitting || state.pendingMarks.has(q()?.id);
  $("wrong-question").hidden = !isWrongQuestion(q()?.id);
  $("withdraw-exam").hidden = !state.session?.submitted;
  $("withdraw-exam").disabled = state.changingSession || state.submitting;
  $("submit-exam").firstChild.textContent = state.session?.submitted ? "重新交卷并更新判分 " : "提交并生成阅卷文件 ";
  const wrongCount = state.questions.filter(item => isWrongQuestion(item.id)).length;
  $("submission-status").textContent = state.session?.submitted ? `已交卷 · 客观题答错 ${wrongCount} 题。提示依据上次交卷；修改后请重新交卷。` : "";
  const groups = new Map();
  state.questions.forEach((item, index) => {
    if (state.marksOnly && !state.markedQuestions.has(item.id)) return;
    const section = paperSection(item);
    if (!groups.has(section)) groups.set(section, []);
    groups.get(section).push({ item, index });
  });
  $("question-list").innerHTML = [...groups].map(([section, items]) => `<section class="question-group"><div class="question-group-title"><span>${section}</span><span>${items.length} 题 · ${items.reduce((sum, {item}) => sum + item.score, 0)} 分</span></div><div class="question-grid">${items.map(({ item, index }) => {
    const done = hasResponse(item);
    const current = index === state.index;
    const marked = state.markedQuestions.has(item.id);
    const wrong = isWrongQuestion(item.id);
    const number = questionNumber(item, index);
    return `<button class="q-row ${current ? "active" : ""} ${done ? "done" : ""} ${marked ? "marked" : ""} ${wrong ? "wrong" : ""}" data-index="${index}" aria-label="第 ${number} 题${done ? "，已作答" : "，未作答"}${marked ? "，已标记不熟练" : ""}${wrong ? "，上次交卷答错" : ""}" aria-current="${current ? "step" : "false"}" title="第 ${number} 题${marked ? " · 已标记不熟练" : ""}${wrong ? " · 上次交卷答错" : ""}"><span>${String(number).padStart(2, "0")}</span></button>`;
  }).join("")}</div></section>`).join("") || '<p class="mark-empty">本卷暂无标记题目。点击题目右上方的“标记不熟练”即可添加。</p>';
  document.querySelectorAll(".q-row").forEach(button => button.addEventListener("click", () => switchQuestion(Number(button.dataset.index))));
}
let studyQueue = Promise.resolve();
let studyOperationsPending = 0;
function queueStudyRequest(path, body) {
  studyOperationsPending++;
  studyQueue = studyQueue.catch(() => {}).then(() => api(path, body)).finally(() => { studyOperationsPending--; });
  studyQueue.catch(() => {});
  return studyQueue;
}
async function toggleQuestionMark() {
  if (!q() || state.changingSession || state.pendingMarks.has(q().id)) return;
  const id = q().id;
  const marked = !state.markedQuestions.has(id);
  state.pendingMarks.add(id);
  if (marked) state.markedQuestions.add(id); else state.markedQuestions.delete(id);
  updateProgress();
  try {
    await queueStudyRequest("/api/mark", { question_id: id, marked });
    setSaveLabel("题目标记已保存到本机");
  } catch (error) {
    if (marked) state.markedQuestions.delete(id); else state.markedQuestions.add(id);
    setSaveLabel(`标记保存失败：${error.message}`);
    throw error;
  } finally {
    state.pendingMarks.delete(id);
    updateProgress();
  }
}
function timerElapsedMs() {
  if (!state.timer) return 0;
  const elapsed = state.timer.elapsed_ms || 0;
  return elapsed + (state.timer.started_at_ms == null ? 0 : Math.max(0, Date.now() + state.timerOffsetMs - state.timer.started_at_ms));
}
function formatElapsed(milliseconds) {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, "0")).join(":");
}
function renderTimer() {
  $("timer-content").hidden = state.timerCollapsed;
  $("timer-collapse").textContent = state.timerCollapsed ? "展开" : "收起";
  $("timer-collapse").setAttribute("aria-expanded", String(!state.timerCollapsed));
  const elapsed = timerElapsedMs();
  const running = state.timer?.started_at_ms != null;
  $("practice-timer").textContent = formatElapsed(elapsed);
  $("timer-status").textContent = running ? "计时中" : elapsed > 0 ? "已暂停" : "未开始";
  $("timer-status").classList.toggle("running", running);
  $("timer-toggle").textContent = running ? "暂停" : elapsed > 0 ? "继续" : "开始";
  $("timer-toggle").disabled = !state.session || state.changingSession || state.submitting || state.timerBusy;
  $("timer-reset").disabled = !state.session || state.changingSession || state.submitting || state.timerBusy || elapsed === 0 && !running;
}
function applyTimer(result) {
  state.timer = result.timer;
  state.timerOffsetMs = result.server_time_ms - Date.now();
  renderTimer();
}
async function changeTimer(action) {
  if (!state.session) return;
  const sid = state.session.session_id;
  state.timerBusy = true;
  renderTimer();
  try {
    const result = await queueStudyRequest("/api/timer", { session_id: sid, action });
    if (state.session?.session_id === sid) applyTimer(result);
  } finally {
    state.timerBusy = false;
    renderTimer();
  }
}
async function pauseSessionTimer() {
  await studyQueue.catch(() => {});
  if (state.timer?.started_at_ms != null) await changeTimer("pause");
}
function navigateQuestion(direction) {
  if (!state.marksOnly) {
    const group = q()?.exam.material_group;
    let next = state.index + direction;
    if (group) {
      while (state.questions[next]?.exam.material_group === group) next += direction;
      const nextGroup = state.questions[next]?.exam.material_group;
      if (nextGroup) while (next > 0 && state.questions[next - 1]?.exam.material_group === nextGroup) next--;
    }
    return switchQuestion(next);
  }
  const indices = state.questions.map((item, index) => state.markedQuestions.has(item.id) ? index : -1).filter(index => index >= 0);
  const next = direction > 0 ? indices.find(index => index > state.index) : [...indices].reverse().find(index => index < state.index);
  if (next !== undefined) switchQuestion(next);
}
function renderImages() {
  const images = state.session?.uploads?.filter(item => item.question_id === q()?.id) || [];
  $("image-list").replaceChildren(...images.map((item, index) => {
    const card = document.createElement("div");
    card.className = "image-card";
    const link = document.createElement("a");
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.title = item.original_name || "查看答题原图";
    const image = document.createElement("img");
    image.src = item.url;
    image.alt = `第 ${index + 1} 张答题图片`;
    const caption = document.createElement("span");
    caption.textContent = `第 ${index + 1} 张 · 查看原图`;
    link.append(image, caption);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "image-delete text-button";
    remove.textContent = "删除";
    remove.setAttribute("aria-label", `删除第 ${index + 1} 张答题图片`);
    remove.addEventListener("click", () => deleteImage(item, remove));
    card.append(link, remove);
    return card;
  }));
  renderUploadStatus();
}
async function deleteImage(item, button) {
  if (!state.session || state.changingSession || state.submitting || !confirm("删除这张答题图片？删除后无法恢复。")) return;
  button.disabled = true;
  try {
    await api("/api/delete-upload", { session_id: state.session.session_id, file: item.file });
    state.session.uploads = state.session.uploads.filter(upload => upload.file !== item.file);
    renderImages();
    updateProgress();
    setSaveLabel("答题图片已删除");
  } catch (error) {
    button.disabled = false;
    setSaveLabel(`图片删除失败：${error.message}`);
  }
}
function renderQuestion() {
  if (!q()) return;
  const item = q();
  const entry = state.catalog?.papers.find(paper => paper.paper === item.exam.paper);
  $("paper-name").textContent = entry?.title || item.exam.paper;
  renderCurrentPaper();
  const totalScore = state.questions.reduce((sum, question) => sum + question.score, 0);
  $("paper-summary").textContent = `${state.questions.length} 题 · ${totalScore} 分` + (entry?.description ? ` · ${entry.description}` : "");
  const ans = responseFor(item);
  $("question-kicker").textContent = paperSection(item);
  $("question-title").textContent = `第 ${questionNumber(item, state.index)} 题`;
  const sectionItems = state.questions.filter(question => paperSection(question) === paperSection(item));
  const sectionScore = sectionItems.reduce((sum, question) => sum + question.score, 0);
  const firstNumber = questionNumber(sectionItems[0], state.questions.indexOf(sectionItems[0]));
  const lastNumber = questionNumber(sectionItems[sectionItems.length - 1], state.questions.indexOf(sectionItems[sectionItems.length - 1]));
  const singleChoice = item.exam.subject === "408" && item.prompt.blocks.some(block => block.type === "choice");
  const politicsRule = item.grading.mode === "single_choice" ? "每小题 1 分，只有一个选项符合题意。" : item.grading.mode === "multiple_choice" ? "每小题 2 分，至少有两个选项符合题意；多选、少选或错选均不得分。" : "每小题 10 分，请结合材料逐问作答，交卷后人工阅卷。";
  $("section-instructions").textContent = `第 ${firstNumber}—${lastNumber} 题，共 ${sectionScore} 分。` + (item.exam.subject === "408" ? (singleChoice ? "每小题 2 分。每小题给出的四个选项中，只有一个选项符合题目要求。" : "请写出必要的计算过程、推理步骤或算法说明。各题分值见题目。") : item.exam.subject === "politics" ? politicsRule : "");
  $("score-chip").textContent = `${item.score} 分 · ${item.suggested_minutes || "—"} 分钟`;
  const shared = item.exam.material_group && item.prompt.shared_material_blocks;
  const siblings = shared ? state.questions.filter(question => question.exam.material_group === item.exam.material_group) : [];
  $("question-body").classList.toggle("has-shared-material", Boolean(shared));
  if (shared) renderSharedQuestions(item, siblings);
  else $("question-body").innerHTML = item.prompt.blocks.map(renderBlock).join("");
  const choice = item.prompt.blocks.find(block => block.type === "choice");
  $("written-answer-area").hidden = Boolean(choice);
  if (choice && !shared) {
    const chosen = ans.selected_option_ids || [];
    document.querySelectorAll('input[name="choice"]').forEach(input => {
      input.checked = chosen.includes(input.value);
      input.addEventListener("change", () => {
        const selected = choice.selection === "single" ? [input.value] : [...document.querySelectorAll('input[name="choice"]:checked')].map(el => el.value);
        saveCurrent({ selected_option_ids: selected });
      });
    });
  }
  const writing = !choice && item.exam.subject.startsWith("english") && item.exam.section.toLowerCase().includes("写作");
  $("answer-label").textContent = writing ? "中文构思 / English draft" : "我的作答";
  $("answer-input").value = ans.text || "";
  $("answer-input").placeholder = writing ? "输入中文构思或英文草稿，也可以上传答题图片。" : "写下你的推导、分析或答案。支持逐题修改。";
  $("word-count").textContent = `${(ans.text || "").trim().length} 字`;
  renderImages();
  updateProgress();
}
function renderSharedQuestions(item, siblings) {
  const first = questionNumber(siblings[0], state.questions.indexOf(siblings[0]));
  const last = questionNumber(siblings[siblings.length - 1], state.questions.indexOf(siblings[siblings.length - 1]));
  $("question-title").textContent = `${item.exam.material_title} · 第 ${first}—${last} 题`;
  $("score-chip").textContent = `${siblings.length} 题 · ${siblings.reduce((sum, question) => sum + question.score, 0)} 分`;
  $("question-body").innerHTML = `<div class="reading-layout"><section class="reading-material" aria-label="共用文章材料"><p class="muted">点击文章图片可放大查看。</p>${item.prompt.shared_material_blocks.map(renderBlock).join("")}</section><section class="reading-questions" aria-label="本篇小题">${siblings.map(question => {
    const number = questionNumber(question, state.questions.indexOf(question));
    const choice = question.prompt.blocks.find(block => block.type === "choice");
    const chosen = responseFor(question).selected_option_ids || [];
    return `<article class="reading-question ${question.id === item.id ? "focused" : ""}" data-question-id="${question.id}"><div class="reading-question-head"><strong>第 ${number} 题</strong><span>${question.score} 分</span></div>${question.prompt.blocks.filter(block => block.type !== "choice").map(renderBlock).join("")}<div class="reading-options">${choice.options.map(option => `<label class="option"><input type="radio" name="choice-${question.id}" value="${option.id}" ${chosen.includes(option.id) ? "checked" : ""}><span><strong>${option.id}.</strong> ${stripMarkdown(option.content)}</span></label>`).join("")}</div></article>`;
  }).join("")}</section></div>`;
  document.querySelectorAll(".reading-question input").forEach(input => input.addEventListener("change", () => {
    const questionId = input.closest(".reading-question").dataset.questionId;
    saveQuestion(questionId, { selected_option_ids: [input.value] });
  }));
}
const pendingSaves = new Map();
const unsavedSaves = new Map();
let saveQueue = Promise.resolve();
let savesInFlight = 0;
let uploadsInFlight = 0;
const sessionPreferencesKey = "kaoyan.exam.activeSessions.v1";
const sessionPositionsKey = "kaoyan.exam.questionPositions.v1";
let sessionPreferences = {};
let sessionPositions = {};
try { sessionPreferences = JSON.parse(localStorage.getItem(sessionPreferencesKey) || "{}") || {}; } catch {}
try { sessionPositions = JSON.parse(localStorage.getItem(sessionPositionsKey) || "{}") || {}; } catch {}
function rememberSession() {
  if (!state.session || !q()) return;
  sessionPreferences[q().exam.paper] = { sessionId: state.session.session_id, questionId: q().id };
  sessionPositions[state.session.session_id] = q().id;
  try {
    localStorage.setItem(sessionPreferencesKey, JSON.stringify(sessionPreferences));
    localStorage.setItem(sessionPositionsKey, JSON.stringify(sessionPositions));
  } catch {}
}
function setSaveLabel(value) { $("save-state").textContent = value; }
function persistPending(key) {
  const pending = pendingSaves.get(key);
  if (!pending) return saveQueue;
  clearTimeout(pending.timer);
  pendingSaves.delete(key);
  pending.enqueued = true;
  savesInFlight++;
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    try {
      const result = await api("/api/save", pending.body);
      if (unsavedSaves.get(key) === pending) unsavedSaves.delete(key);
      if (state.session?.session_id === pending.body.session_id) {
        state.session.updated_at = result.saved_at;
        state.session.answer_file = result.file;
        setSaveLabel(unsavedSaves.size ? "正在保存…" : "已保存到本机");
        updateProgress();
      }
    } catch (error) { setSaveLabel(`保存失败：${error.message}`); throw error; }
    finally { savesInFlight--; pending.enqueued = false; }
  });
  // Debounced saves report failures in the UI; explicit flushes also await them.
  saveQueue.catch(() => {});
  return saveQueue;
}
async function flushPendingSaves() {
  for (const [key, pending] of unsavedSaves) {
    if (!pending.enqueued) {
      pendingSaves.set(key, pending);
      persistPending(key);
    }
  }
  await saveQueue;
  if (unsavedSaves.size) throw new Error("仍有输入未保存，请重试后再切换");
}
async function saveCurrent(changes = {}) {
  if (!state.session || !q()) return;
  return saveQuestion(q().id, changes);
}
async function saveQuestion(questionId, changes = {}) {
  if (!state.session || !state.questions.some(item => item.id === questionId)) return;
  const sessionId = state.session.session_id;
  const key = `${sessionId}:${questionId}`;
  clearTimeout(pendingSaves.get(key)?.timer);
  state.session.responses[questionId] = { ...(state.session.responses[questionId] || {}), ...changes };
  setSaveLabel("正在保存…");
  const pending = {
    body: { session_id: sessionId, question_id: questionId, response: structuredClone(state.session.responses[questionId]) },
    enqueued: false,
    timer: setTimeout(() => persistPending(key), 350)
  };
  pendingSaves.set(key, pending);
  unsavedSaves.set(key, pending);
}
function switchQuestion(index) {
  if (state.changingSession || index < 0 || index >= state.questions.length) return;
  state.index = index;
  rememberSession();
  renderQuestion();
}
function sessionFilter(items) {
  return `question_ids=${encodeURIComponent(JSON.stringify(items.map(item => item.id)))}`;
}
function sameQuestions(record, items) {
  const ids = new Set(record?.question_ids || []);
  return ids.size === items.length && items.every(item => ids.has(item.id));
}
function sessionLabel(record) {
  const date = new Date(record.created_at).toLocaleString("zh-CN", { hour12: false });
  return `${date} · 已答 ${record.answered_count} 题${record.submitted ? " · 已交卷" : ""}`;
}
function renderSessions(records) {
  $("session-select").replaceChildren(...records.map(record => {
    const option = document.createElement("option");
    option.value = record.session_id;
    option.textContent = sessionLabel(record);
    option.selected = record.session_id === state.session.session_id;
    return option;
  }));
}
async function startSession({ newAttempt = false, sessionId = null } = {}) {
  if (state.changingSession || state.submitting) return;
  const paper = $("paper-select").value;
  const previousPaper = q()?.exam.paper;
  const items = state.allQuestions.filter(item => item.exam.paper === paper);
  if (!items.length) return;
  const controls = document.querySelectorAll(sessionControlsSelector);
  state.changingSession = true;
  controls.forEach(control => { control.disabled = true; });
  setSaveLabel("正在保存并切换答卷…");
  try {
    await flushPendingSaves();
    await flushImageUploads();
    await pauseSessionTimer();
    let record;
    if (!newAttempt) {
      const preferredId = sessionId || sessionPreferences[paper]?.sessionId;
      if (preferredId) {
        try { record = await api(`/api/session/${encodeURIComponent(preferredId)}`); }
        catch (error) { if (sessionId) throw error; }
        if (!sameQuestions(record, items)) record = null;
      }
      if (!record) record = await api(`/api/session/latest?${sessionFilter(items)}`);
    }
    const restored = Boolean(record);
    if (!record) record = await api("/api/session", { question_ids: items.map(item => item.id), explicit_new: newAttempt });
    const [records, progress] = await Promise.all([
      api(`/api/sessions?${sessionFilter(items)}`),
      api(`/api/study-state?session_id=${record.session_id}`)
    ]);
    state.questions = items;
    state.session = record;
    state.markedQuestions = new Set(progress.marked_question_ids);
    state.marksOnly = false;
    applyTimer(progress);
    const savedQuestion = sessionPositions[record.session_id] || (sessionPreferences[paper]?.sessionId === record.session_id ? sessionPreferences[paper]?.questionId : null);
    state.index = Math.max(0, items.findIndex(item => item.id === savedQuestion));
    rememberSession();
    const url = new URL(location.href);
    url.searchParams.set("paper", paper);
    history.replaceState(null, "", url);
    const fileLink = $("answer-file-link");
    fileLink.hidden = !record.submitted;
    fileLink.href = `/session-files/${record.session_id}/answers.json`;
    fileLink.download = `kaoyan-answers-${record.session_id}.json`;
    fileLink.textContent = "下载可编辑答卷 JSON";
    renderSessions(records);
    renderQuestion();
    setSaveLabel(restored ? "已恢复本卷答题记录" : "已创建空白答卷，旧记录保留");
  } catch (error) {
    if (previousPaper) $("paper-select").value = previousPaper;
    if (state.session) $("session-select").value = state.session.session_id;
    setSaveLabel(`切换失败，当前答卷保留：${error.message}`);
    throw error;
  } finally {
    state.changingSession = false;
    controls.forEach(control => { control.disabled = false; });
    // Rendering may have replaced choice inputs while controls were disabled.
    document.querySelectorAll('input[name="choice"]').forEach(input => { input.disabled = false; });
    renderTimer();
    updateProgress();
    renderCurrentPaper();
    if ($("paper-library-dialog").open) renderLibraryResults();
  }
}
function renderSources() {
  const labels = { primary: "官方规范", report: "现场报道", secondary: "二手/社区", local: "本地核实", unverified: "待核实" };
  $("source-groups").innerHTML = state.sources.map(group => `<section class="source-card"><h3>${group.group}</h3>${group.items.map(item => `<div class="source-item"><a href="${item.url}" target="_blank" rel="noreferrer">${item.title}<span class="evidence-tag ${item.level === "primary" ? "primary" : ""}">${labels[item.level] || "待核实"}</span></a><div class="source-meta">${item.kind} · ${item.coverage}</div></div>`).join("")}</section>`).join("");
}
async function submitExam() {
  if (!state.session || state.submitting || state.changingSession) return;
  const controls = document.querySelectorAll(sessionControlsSelector);
  state.submitting = true;
  controls.forEach(control => { control.disabled = true; });
  try {
    await flushPendingSaves();
    await flushImageUploads();
    await pauseSessionTimer();
    if (q()) await api("/api/save", { session_id: state.session.session_id, question_id: q().id, response: responseFor(q()) });
    const result = await api("/api/submit", { session_id: state.session.session_id });
    state.session.submitted = true;
    state.session.grading = result.results;
    state.session.answer_file = result.file;
    updateProgress();
    const auto = result.results.filter(item => item.status === "auto_graded");
    const points = auto.reduce((sum, item) => sum + item.score, 0);
    const total = auto.reduce((sum, item) => sum + item.max_score, 0);
    $("submit-summary").textContent = `${result.file}。已保存 ${state.session.uploads.length} 张答题原图。客观题 ${points}/${total} 分；主观题需将阅卷请求发给 Codex，由其读取文字和原图后批改。交卷后仍可继续修改。`;
    $("grading-summary").innerHTML = result.results.map(item => `<div class="grade-row"><span>第 ${questionNumber(state.questions.find(x => x.id === item.question_id), state.questions.findIndex(x => x.id === item.question_id))} 题</span><span class="grade-score">${item.score === null ? "待人工阅卷" : `${item.score} / ${item.max_score}`}</span></div>`).join("");
    const fileLink = $("answer-file-link");
    fileLink.href = `/session-files/${state.session.session_id}/answers.json`;
    fileLink.download = `kaoyan-answers-${state.session.session_id}.json`;
    fileLink.textContent = "下载可编辑答卷 JSON";
    fileLink.hidden = false;
    $("submit-dialog").showModal();
  } finally {
    state.submitting = false;
    controls.forEach(control => { control.disabled = false; });
    renderTimer();
    renderUploadStatus();
    updateProgress();
  }
}

async function withdrawExam() {
  if (!state.session?.submitted || state.submitting || state.changingSession) return;
  const controls = document.querySelectorAll(sessionControlsSelector);
  state.submitting = true;
  controls.forEach(control => { control.disabled = true; });
  updateProgress();
  try {
    await flushPendingSaves();
    await flushImageUploads();
    state.session = await api("/api/withdraw", { session_id: state.session.session_id });
    $("answer-file-link").hidden = true;
    $("grading-summary").replaceChildren();
    $("submit-dialog").close();
    updateProgress();
    setSaveLabel("已撤回交卷，作答和图片保留");
  } finally {
    state.submitting = false;
    controls.forEach(control => { control.disabled = false; });
    renderTimer();
    renderUploadStatus();
    updateProgress();
  }
}
$("withdraw-exam").addEventListener("click", () => withdrawExam().catch(error => alert(`撤回失败：${error.message}`)));
$("answer-input").addEventListener("input", () => {
  const text = $("answer-input").value;
  $("word-count").textContent = `${text.trim().length} 字`;
  saveCurrent({ text });
});
$("prev-question").addEventListener("click", () => navigateQuestion(-1));
$("next-question").addEventListener("click", () => navigateQuestion(1));
$("mark-question").addEventListener("click", () => toggleQuestionMark().catch(error => alert(error.message)));
$("marks-only").addEventListener("click", () => {
  state.marksOnly = !state.marksOnly;
  if (state.marksOnly && !state.markedQuestions.has(q()?.id)) {
    const first = state.questions.findIndex(item => state.markedQuestions.has(item.id));
    if (first >= 0) switchQuestion(first);
  }
  updateProgress();
});
$("timer-toggle").addEventListener("click", () => changeTimer(state.timer?.started_at_ms != null ? "pause" : "start").catch(error => alert(`计时保存失败：${error.message}`)));
$("timer-reset").addEventListener("click", () => {
  if (confirm("重置会将本答卷计时清零并暂停。作答和题目标记会保留。是否重置？")) {
    changeTimer("reset").catch(error => alert(`计时保存失败：${error.message}`));
  }
});
$("timer-collapse").addEventListener("click", () => {
  state.timerCollapsed = !state.timerCollapsed;
  try { localStorage.setItem(timerCollapsedKey, String(state.timerCollapsed)); } catch {}
  renderTimer();
});
setInterval(renderTimer, 250);
$("submit-exam").addEventListener("click", () => submitExam().catch(error => alert(error.message)));
$("close-dialog").addEventListener("click", () => $("submit-dialog").close());
$("copy-path").addEventListener("click", async () => {
  await navigator.clipboard.writeText(state.session.answer_file);
  $("copy-path").textContent = "已复制";
});
$("copy-grading-prompt").addEventListener("click", async () => {
  await navigator.clipboard.writeText(gradingRequest());
  $("copy-grading-prompt").textContent = "阅卷请求已复制";
});
$("new-session").addEventListener("click", () => {
  if (confirm("新建练习将另建一份空白答卷。当前作答会先保存，原答卷可从右侧“答卷记录”恢复。是否新建？")) {
    startSession({ newAttempt: true }).catch(error => alert(error.message));
  }
});
$("session-select").addEventListener("change", () => startSession({ sessionId: $("session-select").value }).catch(error => alert(error.message)));
window.addEventListener("beforeunload", event => {
  if (unsavedSaves.size || savesInFlight || uploadsInFlight || pendingImageUploads.size || studyOperationsPending) {
    event.preventDefault();
    event.returnValue = "当前输入尚未保存完成，请稍候再离开。";
  }
});
$("upload-image").addEventListener("click", () => $("image-input").click());
const pendingImageUploads = new Map();
const uploadMessages = new Map();
let uploadQueue = Promise.resolve();
let uploadSequence = 0;
function imageContextKey(context) { return `${context.sessionId}:${context.questionId}`; }
function renderUploadStatus() {
  const key = imageContextKey({ sessionId: state.session?.session_id, questionId: q()?.id });
  const pending = [...pendingImageUploads.values()].filter(job => imageContextKey(job) === key);
  const failed = pending.filter(job => job.status === "failed");
  const active = pending.length - failed.length;
  const parts = [];
  if (active) parts.push(`正在保存 ${active} 张图片，请稍候。`);
  if (failed.length) parts.push(`${failed.length} 张图片未保存：${failed.map(job => `${job.file.name}（${job.error}）`).join("；")}。请重试，成功前不要关闭页面。`);
  if (!pending.length && uploadMessages.has(key)) parts.push(uploadMessages.get(key));
  $("upload-status").textContent = parts.join(" ");
  $("upload-status").hidden = !parts.length;
  $("upload-status").classList.toggle("upload-error", failed.length > 0);
  $("retry-image-upload").hidden = !failed.length;
  $("retry-image-upload").disabled = state.changingSession || state.submitting;
}
function canAcceptImages() {
  return state.session && q() && !state.changingSession && !state.submitting && !$("practice-view").hidden && !$("written-answer-area").hidden;
}
async function uploadImage(job) {
  job.status = "uploading";
  renderUploadStatus();
  try {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("无法读取图片"));
      reader.onabort = () => reject(new Error("图片读取已中止"));
      reader.readAsDataURL(job.file);
    });
    saveQueue = saveQueue.catch(() => {}).then(() => api("/api/upload", {
      session_id: job.sessionId, question_id: job.questionId,
      mime: job.file.type, original_name: job.file.name, data
    }));
    const uploaded = await saveQueue;
    pendingImageUploads.delete(job.id);
    uploadMessages.set(imageContextKey(job), "图片已保存到当前题目，点击缩略图可查看原图。");
    if (state.session?.session_id === job.sessionId) {
      state.session.uploads.push(uploaded);
      renderImages();
      updateProgress();
    }
    setSaveLabel(`第 ${job.number} 题图片已保存到本机`);
  } catch (error) {
    job.status = "failed";
    job.error = error.message;
    setSaveLabel(`第 ${job.number} 题图片未保存，请重试`);
  } finally {
    uploadsInFlight--;
    renderUploadStatus();
  }
}
function queueImageJobs(jobs) {
  jobs.forEach(job => { job.status = "queued"; uploadsInFlight++; });
  uploadQueue = uploadQueue.then(async () => {
    for (const job of jobs) await uploadImage(job);
  });
  renderUploadStatus();
}
function acceptImages(files) {
  if (!canAcceptImages()) return;
  const context = { sessionId: state.session.session_id, questionId: q().id, number: questionNumber(q(), state.index) };
  const jobs = [];
  const rejected = [];
  for (const file of files) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
      rejected.push(`${file.name || "图片"}：请选择不超过 8 MB 的 PNG、JPG 或 WebP 图片`);
      continue;
    }
    const job = { ...context, file, id: ++uploadSequence, status: "queued" };
    pendingImageUploads.set(job.id, job);
    jobs.push(job);
  }
  if (rejected.length) {
    uploadMessages.set(imageContextKey(context), rejected.join("；"));
    setSaveLabel("部分文件未接受，请检查图片格式和大小");
  } else uploadMessages.delete(imageContextKey(context));
  if (jobs.length) queueImageJobs(jobs);
  else renderUploadStatus();
}
async function flushImageUploads() {
  await uploadQueue;
  if (pendingImageUploads.size) {
    const numbers = [...new Set([...pendingImageUploads.values()].map(job => job.number))].join("、");
    throw new Error(`第 ${numbers} 题仍有图片未保存，请回到这些题目点击“重试未保存图片”后再切换或交卷。`);
  }
}
$("retry-image-upload").addEventListener("click", () => {
  const jobs = [...pendingImageUploads.values()].filter(job => job.status === "failed" && job.sessionId === state.session?.session_id && job.questionId === q()?.id);
  queueImageJobs(jobs);
});
$("image-input").addEventListener("change", event => {
  const files = [...event.target.files];
  event.target.value = "";
  acceptImages(files);
});
const paperPanel = document.querySelector(".paper-panel");
paperPanel.addEventListener("dragover", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = canAcceptImages() ? "copy" : "none";
  $("image-drop-zone").classList.toggle("drag-active", Boolean(canAcceptImages()));
});
paperPanel.addEventListener("dragleave", event => {
  if (!paperPanel.contains(event.relatedTarget)) $("image-drop-zone").classList.remove("drag-active");
});
paperPanel.addEventListener("drop", event => {
  $("image-drop-zone").classList.remove("drag-active");
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  acceptImages([...event.dataTransfer.files]);
});
document.addEventListener("paste", event => {
  if (!canAcceptImages() || $("submit-dialog").open || $("paper-library-dialog").open) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith("image/"));
  if (!files.length) return;
  event.preventDefault();
  acceptImages(files);
});
function gradingRequest() {
  const folder = state.session.answer_file.replace(/[/\\][^/\\]+$/, "");
  const images = state.session.uploads.map(item => `- ${item.question_id}：${folder}/${item.file}`).join("\n");
  return `请批改我的考研练习答卷：${state.session.answer_file}\n请先读取 answers.json，按 question_ids 和 uploads[].question_id 关联题目与作答，再逐张打开同目录的答题原图，结合文字作答批改。仅有图片的题目也属于已作答；不要只读取 JSON 或缩略图。\n${images ? `答题原图清单：\n${images}\n` : ""}题干位于同项目 bank/ 中，请按题目 ID 查找；交卷后的 grading 包含客观题判分和主观题评分蓝图。选择题给出正确选项和错因；综合题按分问、步骤与关键结论给分。区分概念错误、计算错误、条件漏读、题面歧义和尚未作答。图像或笔迹不清时说明无法确认的部分，不要直接判为概念错误。必要时核查可靠来源，区分官方依据与训练估分。`;
}
document.querySelectorAll(".view-toggle").forEach(button => button.addEventListener("click", () => {
  const sources = button.dataset.view === "sources";
  $("practice-view").hidden = sources;
  $("sources-view").hidden = !sources;
  $("page-title").textContent = sources ? "真题与阅卷依据" : "练习台";
  button.innerHTML = sources ? '<span aria-hidden="true">←</span> 返回练习' : '<span aria-hidden="true">↗</span> 真题与阅卷依据';
  button.dataset.view = sources ? "practice" : "sources";
}));
async function init() {
  [state.allQuestions, state.sources, state.catalog] = await Promise.all([
    api("/api/questions"), api("/api/sources"),
    api("/assets/metadata/paper-catalog.json").catch(() => null)
  ]);
  const papers = [...new Set(state.allQuestions.map(item => item.exam.paper))];
  renderSources();
  if (!papers.length) {
    $("current-paper-label").textContent = "题库为空";
    $("paper-name").textContent = "准备你的第一份练习";
    $("paper-summary").innerHTML = '尚未导入题目。请先按<a href="/local-materials.html">本地资料说明</a>准备题目，然后刷新页面。';
    document.querySelector(".workspace-grid").hidden = true;
    $("new-session").disabled = true;
    setSaveLabel("尚未创建答卷");
    return;
  }
  renderPaperCatalog(papers);
  const params = new URLSearchParams(location.search);
  if (papers.includes(params.get("paper"))) $("paper-select").value = params.get("paper");
  else if (papers.includes(state.catalog?.default_paper)) $("paper-select").value = state.catalog.default_paper;
  else if (papers.includes("408 综合模拟卷 02 · 近年真题题型参照")) $("paper-select").value = "408 综合模拟卷 02 · 近年真题题型参照";
  state.questions = state.allQuestions.filter(item => item.exam.paper === $("paper-select").value);
  await startSession();
}
function renderPaperCatalog(papers) {
  const groups = [...(state.catalog?.groups || [])].sort((a, b) => a.order - b.order);
  const entries = new Map((state.catalog?.papers || []).map(entry => [entry.paper, entry]));
  const groupIds = new Set(groups.map(group => group.id));
  groups.push({ id: "other", label: "其他题库" });
  const fragments = [];
  for (const group of groups) {
    const grouped = papers.filter(paper => {
      const id = entries.get(paper)?.group;
      return group.id === "other" ? !groupIds.has(id) : id === group.id;
    }).sort((a, b) => (entries.get(a)?.order ?? 0) - (entries.get(b)?.order ?? 0) || a.localeCompare(b, "zh-CN"));
    if (!grouped.length) continue;
    const node = document.createElement("optgroup");
    node.label = group.label;
    for (const paper of grouped) {
      const questions = state.allQuestions.filter(item => item.exam.paper === paper);
      const option = document.createElement("option");
      option.value = paper;
      option.textContent = `${entries.get(paper)?.title || paper} · ${questions.length} 题 / ${questions.reduce((sum, item) => sum + item.score, 0)} 分`;
      node.append(option);
    }
    fragments.push(node);
  }
  $("paper-select").replaceChildren(...fragments);
  const questionGroups = new Map();
  for (const item of state.allQuestions) {
    if (!questionGroups.has(item.exam.paper)) questionGroups.set(item.exam.paper, []);
    questionGroups.get(item.exam.paper).push(item);
  }
  const types = { recent: "原创专题", mock: "模拟卷", past: "历年真题", "english1-past": "历年真题", "math1-past": "历年真题", "politics-past": "历年真题", math: "原创专题", legacy: "基础与旧版" };
  paperLibrary.entries = [...$("paper-select").options].map(option => {
    const paper = option.value;
    const entry = entries.get(paper);
    const questions = questionGroups.get(paper);
    const subjects = [...new Set(questions.map(item => item.exam.subject))];
    const subject = subjects.length === 1 ? subjectNames[subjects[0]] || subjects[0] : "其他";
    const type = types[entry?.group] || (entry?.status === "legacy" ? "基础与旧版" : /真题/.test(paper) ? "历年真题" : /模拟/.test(paper) ? "模拟卷" : /专题|诊断|原创训练/.test(paper) ? "原创专题" : "其他类型");
    return { paper, title: entry?.title || paper, subject, type, count: questions.length, score: questions.reduce((sum, item) => sum + item.score, 0) };
  });
  const allSubjects = [...new Set(paperLibrary.entries.map(entry => entry.subject))];
  const preferredSubjects = ["408", "数学一", "数学二", "数学三", "英语一", "英语二", "政治", "其他"];
  allSubjects.sort((a, b) => {
    const rank = name => preferredSubjects.includes(name) ? preferredSubjects.indexOf(name) : preferredSubjects.length;
    return rank(a) - rank(b) || a.localeCompare(b, "zh-CN");
  });
  $("library-subjects").replaceChildren(...["全部", ...allSubjects].map(subject => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "library-subject-button";
    button.dataset.subject = subject;
    button.textContent = subject;
    button.addEventListener("click", () => {
      paperLibrary.subject = subject;
      paperLibrary.page = 0;
      renderLibraryResults();
    });
    return button;
  }));
  const availableTypes = new Set(paperLibrary.entries.map(entry => entry.type));
  $("library-type").replaceChildren(...["全部类型", "历年真题", "原创专题", "模拟卷", "基础与旧版", "其他类型"].filter(type => type === "全部类型" || availableTypes.has(type)).map(type => {
    const option = document.createElement("option");
    option.value = type;
    option.textContent = type;
    return option;
  }));
}
function paperDisplayName(entry) {
  return entry.title.includes(entry.subject) ? entry.title : `${entry.subject} · ${entry.title}`;
}
function renderCurrentPaper() {
  const entry = paperLibrary.entries.find(item => item.paper === $("paper-select").value);
  if (!entry) return;
  $("current-paper-label").textContent = paperDisplayName(entry);
  $("open-paper-library").title = `当前试卷：${entry.paper}；点击切换试卷`;
  $("library-current-paper").textContent = `当前：${paperDisplayName(entry)}`;
}
function filteredLibraryPapers() {
  const words = paperLibrary.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return paperLibrary.entries.filter(entry => (paperLibrary.subject === "全部" || entry.subject === paperLibrary.subject)
    && (paperLibrary.type === "全部类型" || entry.type === paperLibrary.type)
    && words.every(word => `${entry.paper} ${entry.title} ${entry.subject} ${entry.type}`.toLocaleLowerCase().includes(word)));
}
function renderLibrarySelection() {
  const selected = paperLibrary.entries.find(entry => entry.paper === paperLibrary.selectedPaper);
  const current = $("paper-select").value;
  $("library-selected-title").textContent = selected ? paperDisplayName(selected) : "请选择一套试卷";
  $("library-choose").disabled = !selected || selected.paper === current || state.changingSession || state.submitting;
  $("library-choose").textContent = state.changingSession ? "正在保存并切换…" : selected?.paper === current ? "当前使用 ✓" : "选用这套 →";
  $("library-results").querySelectorAll(".library-paper-row").forEach(row => row.classList.toggle("is-selected", row.querySelector("input").value === paperLibrary.selectedPaper));
}
function renderLibraryResults() {
  const papers = filteredLibraryPapers();
  const pages = Math.max(1, Math.ceil(papers.length / paperLibrary.pageSize));
  paperLibrary.page = Math.max(0, Math.min(paperLibrary.page, pages - 1));
  $("library-subjects").querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.subject === paperLibrary.subject)));
  $("library-result-count").textContent = `${papers.length} 套试卷`;
  $("library-page-count").textContent = `${paperLibrary.page + 1} / ${pages} 页`;
  $("library-previous").disabled = paperLibrary.page === 0 || state.changingSession;
  $("library-next").disabled = paperLibrary.page === pages - 1 || state.changingSession;
  const rows = papers.slice(paperLibrary.page * paperLibrary.pageSize, (paperLibrary.page + 1) * paperLibrary.pageSize).map(entry => {
    const row = document.createElement("label");
    row.className = "library-paper-row";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "library-paper";
    radio.value = entry.paper;
    radio.checked = entry.paper === paperLibrary.selectedPaper;
    radio.disabled = state.changingSession;
    radio.setAttribute("aria-label", `${entry.paper}，${entry.count} 题，${entry.score} 分`);
    const body = document.createElement("span");
    body.className = "library-row-body";
    const title = document.createElement("span");
    title.className = "library-row-title";
    title.textContent = entry.title;
    if (entry.paper === $("paper-select").value) {
      const current = document.createElement("span");
      current.className = "library-current-tag";
      current.textContent = "当前";
      title.append(current);
    }
    const subtitle = document.createElement("span");
    subtitle.className = "library-row-subtitle";
    subtitle.textContent = `${entry.subject} · ${entry.type}`;
    body.append(title, subtitle);
    const stats = document.createElement("span");
    stats.className = "library-row-stats";
    stats.textContent = `${entry.count} 题 · ${entry.score} 分`;
    row.append(radio, body, stats);
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "library-empty";
    empty.textContent = "没有找到试卷，请换一个科目、类型或关键词。";
    rows.push(empty);
  }
  $("library-results").replaceChildren(...rows);
  $("paper-library-dialog").querySelector(".paper-library-body").scrollTop = 0;
  renderLibrarySelection();
}
function openPaperLibrary() {
  if (state.changingSession || state.submitting || !state.session) return;
  const current = paperLibrary.entries.find(entry => entry.paper === $("paper-select").value);
  paperLibrary.selectedPaper = current.paper;
  paperLibrary.subject = current.subject;
  paperLibrary.type = "全部类型";
  paperLibrary.query = "";
  $("library-search").value = "";
  $("library-type").value = "全部类型";
  $("library-error").hidden = true;
  const papers = filteredLibraryPapers();
  paperLibrary.page = Math.floor(papers.findIndex(entry => entry.paper === current.paper) / paperLibrary.pageSize);
  renderCurrentPaper();
  renderLibraryResults();
  $("paper-library-dialog").showModal();
  $("library-search").focus();
}
async function chooseLibraryPaper() {
  if (state.changingSession || state.submitting || !paperLibrary.selectedPaper || paperLibrary.selectedPaper === $("paper-select").value) return;
  $("library-error").hidden = true;
  $("paper-select").value = paperLibrary.selectedPaper;
  const switching = startSession();
  renderLibrarySelection();
  try {
    await switching;
    $("paper-library-dialog").close();
  } catch (error) {
    $("library-error").textContent = `切换失败：${error.message}。请重试。`;
    $("library-error").hidden = false;
    renderLibrarySelection();
  }
}
$("open-paper-library").addEventListener("click", openPaperLibrary);
$("close-paper-library").addEventListener("click", () => $("paper-library-dialog").close());
$("paper-library-dialog").addEventListener("close", () => $("open-paper-library").focus());
$("paper-library-dialog").addEventListener("click", event => {
  if (event.target === $("paper-library-dialog") && !state.changingSession) $("paper-library-dialog").close();
});
$("paper-library-dialog").addEventListener("cancel", event => { if (state.changingSession) event.preventDefault(); });
$("library-search").addEventListener("input", event => {
  paperLibrary.query = event.target.value;
  paperLibrary.page = 0;
  renderLibraryResults();
});
$("library-type").addEventListener("change", event => {
  paperLibrary.type = event.target.value;
  paperLibrary.page = 0;
  renderLibraryResults();
});
$("library-results").addEventListener("change", event => {
  if (event.target.name !== "library-paper") return;
  paperLibrary.selectedPaper = event.target.value;
  $("library-error").hidden = true;
  renderLibrarySelection();
});
$("library-previous").addEventListener("click", () => { paperLibrary.page--; renderLibraryResults(); });
$("library-next").addEventListener("click", () => { paperLibrary.page++; renderLibraryResults(); });
$("library-choose").addEventListener("click", chooseLibraryPaper);
$("paper-select").addEventListener("change", () => startSession().catch(error => alert(error.message)));
init().catch(error => { document.body.innerHTML = `<pre style="padding:30px">加载失败：${error.message}</pre>`; });
