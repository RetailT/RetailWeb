import { useState, useRef, useEffect } from "react";
import { jwtDecode } from "jwt-decode";
import axios from "axios";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  Sparkles,
  Send,
  Download,
  Trash2,
  User,
  Bot,
  Loader2,
  AlertCircle,
  Mic,
  Square,
} from "lucide-react";

const SUGGESTIONS = [
  "Today's net sales by branch",
  "Cash vs card sales today",
  "Top 10 products this month",
  "Compare this month vs last month",
  "Daily sales for the last 7 days",
];

const INTRO = {
  id: "intro",
  role: "assistant",
  intro: true,
  content:
    "Hi! I can generate sales reports for you. Type or speak in plain English (or Sinhala), for example by branch, product, day, month or hour. I can also show discounts, returns, VAT/NBT, and cash / card / non-cash sales.",
};

// ---- Voice input (browser Web Speech API: Chrome, Edge, Safari) ----
const SpeechRecognition =
  typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);

const VOICE_LANGS = [
  { code: "en-US", label: "English" },
  { code: "si-LK", label: "සිංහල" },
  { code: "ta-LK", label: "தமிழ்" },
];

const VOICE_ERRORS = {
  "not-allowed": "Microphone is blocked. Allow it in your browser's site settings and try again.",
  "service-not-allowed": "Voice input is not allowed on this browser or device.",
  "no-speech": "I didn't hear anything. Tap the mic and speak again.",
  "audio-capture": "No microphone was found.",
  network: "Voice input needs an internet connection.",
  "language-not-supported": "This browser does not support the selected voice language.",
};

const SILENCE_MS = 5000; // auto send after this much silence

const DIM_LABEL = {
  branch: "Branch",
  product: "Product",
  type: "Sale Type",
  day: "Date",
  month: "Month",
  hour: "Hour",
};

const NOT_RECORDED = "-";

const fmtMoney = (n) =>
  Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtByType = (type, v) => (type === "qty" ? fmtQty(v) : fmtMoney(v));

// Payment figures (cash / card / non-cash) are not reliable when a period has no
// payment records, so we show "-" for those instead of a misleading number.
const metricValue = (m, source) => {
  if (m.payment && Number(source?.paymentRows) === 0) return NOT_RECORDED;
  return fmtByType(m.type, source?.[m.field]);
};

const paymentMissing = (report) =>
  report.metrics.some((m) => m.payment) &&
  (Number(report.totals?.paymentRows) === 0 ||
    report.rows.some((r) => Number(r.paymentRows) === 0));

// ---- table columns = only the metrics chosen for this question ----
const getColumns = (report) => report.metrics;

// ---- summary figures (totals) = only the chosen metrics ----
const getSummaryItems = (report) =>
  report.metrics.map((m) => {
    let label = m.type === "money" ? `${m.label} (Rs.)` : m.label;
    if (m.key === "returns" && report.totals?.returnCount !== undefined) {
      label = `${m.label} (Rs.) [${fmtQty(report.totals.returnCount)}]`;
    }
    return { label, value: metricValue(m, report.totals), key: m.key };
  });

const periodText = (report) =>
  report.startDate === report.endDate ? report.startDate : `${report.startDate} to ${report.endDate}`;

const filterText = (report) =>
  [
    report.branches.length ? report.branches.join(", ") : "All branches",
    report.productSearch ? `Product: "${report.productSearch}"` : null,
  ]
    .filter(Boolean)
    .join(" | ");

const isTopLimited = (report) =>
  report.dimension !== "none" &&
  report.rows.length >= report.topN &&
  (report.dimension === "product" || report.dimension === "branch");

// ---- PDF export: all reports of one answer go into ONE file ----
const drawReport = (doc, report, top) => {
  const cols = getColumns(report);
  const margin = 40;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // start on a new page if there is not enough room left for this section
  if (top > pageHeight - 190) {
    doc.addPage();
    top = 50;
  }

  // Header
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(17, 24, 39);
  doc.text(report.title, margin, top);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  doc.text(`Period: ${periodText(report)}`, margin, top + 18);
  doc.text(filterText(report).replace(/\|/g, "  |  "), margin, top + 32, {
    maxWidth: pageWidth - margin * 2,
  });

  doc.setDrawColor(229, 231, 235);
  doc.line(margin, top + 45, pageWidth - margin, top + 45);

  // Summary (4 columns: label, value, label, value)
  const items = getSummaryItems(report);
  const pairs = [];
  for (let i = 0; i < items.length; i += 2) {
    pairs.push([
      items[i].label,
      items[i].value,
      items[i + 1] ? items[i + 1].label : "",
      items[i + 1] ? items[i + 1].value : "",
    ]);
  }
  autoTable(doc, {
    body: pairs,
    startY: top + 52,
    margin: { left: margin, right: margin },
    theme: "plain",
    styles: { font: "helvetica", fontSize: 9, cellPadding: 3, textColor: [55, 65, 81] },
    columnStyles: {
      0: { textColor: [107, 114, 128] },
      1: { halign: "right", fontStyle: "bold" },
      2: { textColor: [107, 114, 128] },
      3: { halign: "right", fontStyle: "bold" },
    },
  });

  let y = doc.lastAutoTable.finalY + 14;
  doc.line(margin, y - 6, pageWidth - margin, y - 6);

  // Table
  if (report.dimension !== "none") {
    if (report.rows.length === 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(11);
      doc.setTextColor(107, 114, 128);
      doc.text("No sales data for this period.", margin, y + 14);
      y += 20;
    } else {
      const hasCode = report.rows.some((r) => r.code);
      const head = [[DIM_LABEL[report.dimension] || "Item", ...(hasCode ? ["Code"] : []), ...cols.map((c) => c.label)]];
      const body = report.rows.map((r) => [
        r.label || "",
        ...(hasCode ? [r.code || ""] : []),
        ...cols.map((c) => metricValue(c, r)),
      ]);

      const firstNumericCol = hasCode ? 2 : 1;
      const columnStyles = {};
      for (let c = firstNumericCol; c < head[0].length; c++) columnStyles[c] = { halign: "right" };

      autoTable(doc, {
        head,
        body,
        startY: y,
        margin: { left: margin, right: margin, bottom: 50 },
        theme: "striped",
        styles: { font: "helvetica", fontSize: 9, cellPadding: 5, textColor: [55, 65, 81] },
        headStyles: { fillColor: [249, 115, 22], textColor: 255, fontStyle: "bold" },
        alternateRowStyles: { fillColor: [249, 250, 251] },
        columnStyles,
      });
      y = doc.lastAutoTable.finalY + 6;
    }
  }

  const notes = [];
  if (isTopLimited(report)) notes.push(`Showing the top ${report.topN}. Totals above include all rows.`);
  if (paymentMissing(report)) notes.push(`"${NOT_RECORDED}" = payment details not recorded.`);
  if (notes.length) {
    if (y + 12 > pageHeight - 40) {
      doc.addPage();
      y = 50;
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(156, 163, 175);
    doc.text(notes.join("  "), margin, y + 8);
    y += 14;
  }

  return y; // where this section ended
};

const downloadPdf = (reports) => {
  const landscape = reports.some((r) => r.dimension !== "none" && r.metrics.length > 4);
  const doc = new jsPDF({ orientation: landscape ? "landscape" : "portrait", unit: "pt", format: "a4" });
  const margin = 40;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  let y = 50;
  reports.forEach((report, i) => {
    y = drawReport(doc, report, i === 0 ? y : y + 34);
  });

  // Footer on every page
  const pages = doc.getNumberOfPages();
  const generated = new Date().toLocaleString("en-GB");
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(156, 163, 175);
    doc.text(`RTPOS AI Report Assistant | Generated ${generated}`, margin, pageHeight - 25);
    doc.text(`Page ${i} of ${pages}`, pageWidth - margin, pageHeight - 25, { align: "right" });
  }

  const start = reports.map((r) => r.startDate).sort()[0];
  const end = reports.map((r) => r.endDate).sort().pop();
  const name = reports.length > 1 ? "sales_report" : reports[0].title;
  doc.save(`${name.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}_${start}_${end}.pdf`);
};

// ---- One report (totals + table) ----
const HEADLINE_STYLES = [
  { bg: "bg-orange-50", text: "text-orange-600" },
  { bg: "bg-emerald-50", text: "text-emerald-600" },
  { bg: "bg-red-50", text: "text-red-500" },
];

const ReportCard = ({ report, showPdf }) => {
  const hasCode = report.rows.some((r) => r.code);
  const cols = getColumns(report);
  const items = getSummaryItems(report);
  const headline = items.slice(0, 3);
  const rest = items.slice(3);
  const headlineGrid =
    headline.length === 1 ? "grid-cols-1" : headline.length === 2 ? "grid-cols-2" : "grid-cols-3";

  return (
    <div className="mt-3 overflow-hidden bg-white border border-gray-200 rounded-xl">
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-gray-100 bg-gray-50">
        <div className="min-w-0">
          <p className="text-sm font-bold text-gray-800 truncate">{report.title}</p>
          <p className="text-xs text-gray-400">
            {periodText(report)} | {filterText(report)}
          </p>
        </div>
        {showPdf && (
          <button
            onClick={() => downloadPdf([report])}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-600 transition bg-white border border-gray-200 rounded-lg shrink-0 hover:border-orange-300 hover:text-orange-600"
          >
            <Download className="w-3.5 h-3.5" />
            PDF
          </button>
        )}
      </div>

      {/* Headline figures (only the metrics asked for) */}
      <div className={`grid gap-3 p-4 ${rest.length ? "pb-2" : ""} ${headlineGrid}`}>
        {headline.map((it, i) => (
          <div key={it.key} className={`p-3 rounded-lg ${HEADLINE_STYLES[i].bg}`}>
            <p className="text-[11px] font-medium text-gray-400">{it.label}</p>
            <p className={`text-sm font-extrabold sm:text-base ${HEADLINE_STYLES[i].text}`}>
              {it.value}
            </p>
          </div>
        ))}
      </div>

      {/* Other requested figures */}
      {rest.length > 0 && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-1 px-4 pb-4 sm:grid-cols-3">
          {rest.map((it) => (
            <div
              key={it.key}
              className="flex items-center justify-between py-1 text-xs border-b border-gray-50"
            >
              <span className="text-gray-400">{it.label}</span>
              <span className="font-semibold text-gray-700">{it.value}</span>
            </div>
          ))}
        </div>
      )}

      {report.dimension !== "none" && (
        <div className="px-4 pb-4 overflow-x-auto">
          {report.rows.length === 0 ? (
            <p className="py-4 text-sm text-center text-gray-400">No sales data for this period.</p>
          ) : (
            <table className={`w-full text-xs text-left ${cols.length > 2 ? "min-w-[320px]" : ""}`}>
              <thead>
                <tr className="border-b border-gray-100">
                  <th className="py-2 pr-3 font-semibold text-gray-400 whitespace-nowrap">
                    {DIM_LABEL[report.dimension]}
                  </th>
                  {cols.map((c) => (
                    <th
                      key={c.key}
                      className="py-2 pr-3 font-semibold text-right text-gray-400 whitespace-nowrap"
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r, i) => (
                  <tr key={i} className="border-b border-gray-50 last:border-0 hover:bg-gray-50">
                    <td className="py-2 pr-3 font-medium text-gray-700">
                      {r.label}
                      {hasCode && r.code && (
                        <span className="block text-[10px] text-gray-400">{r.code}</span>
                      )}
                    </td>
                    {cols.map((c, ci) => (
                      <td
                        key={c.key}
                        className={`py-2 pr-3 text-right whitespace-nowrap ${
                          ci === 0
                            ? "font-semibold text-gray-800"
                            : c.key === "returns"
                            ? "text-red-400"
                            : "text-gray-500"
                        }`}
                      >
                        {metricValue(c, r)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {isTopLimited(report) && (
            <p className="pt-2 text-[11px] text-gray-400">
              Showing the top {report.topN}. Totals above include all rows.
            </p>
          )}
        </div>
      )}

      {paymentMissing(report) && (
        <p className="px-4 pb-3 text-[11px] text-gray-400">
          "{NOT_RECORDED}" means payment details (cash / card) are not recorded for that period.
        </p>
      )}
      {report.mode === "product" && (
        <p className="px-4 pb-3 text-[11px] text-gray-400">
          These are item-level figures. Subtotal discounts, taxes and payments are not recorded
          per item.
        </p>
      )}
    </div>
  );
};

// ---- Main chat panel ----
const AiReportChat = ({ authToken }) => {
  const [messages, setMessages] = useState([INTRO]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState("en-US");
  const [voiceError, setVoiceError] = useState("");
  const [fromVoice, setFromVoice] = useState(false); // shows the "check before sending" hint
  const scrollRef = useRef(null);
  const idRef = useRef(1);
  const inputRef = useRef(null);
  const recognitionRef = useRef(null);
  const stopRef = useRef(false); // true once the user taps stop
  const silenceRef = useRef(null); // running 5 second silence timer
  const sendRef = useRef(null); // always points to the latest sendMessage

  // keep the chat box scrolled to the newest message (without scrolling the whole page)
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  // grow the text box with its content, so words are never cut off
  useEffect(() => {
    const resize = () => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = "auto";
      const needed = el.scrollHeight + (el.offsetHeight - el.clientHeight);
      el.style.height = `${Math.min(needed, 128)}px`;
      el.style.overflowY = needed > 128 ? "auto" : "hidden";
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [input]);

  // stops listening immediately (the text already in the box is kept)
  const cancelVoice = () => {
    clearTimeout(silenceRef.current);
    silenceRef.current = null;
    const r = recognitionRef.current;
    if (!r) return;
    r.onresult = r.onerror = r.onend = null;
    r.abort();
    recognitionRef.current = null;
    setListening(false);
  };

  // stop the microphone if the component is closed
  useEffect(
    () => () => {
      clearTimeout(silenceRef.current);
      const r = recognitionRef.current;
      if (!r) return;
      r.onresult = r.onerror = r.onend = null;
      r.abort();
    },
    []
  );

  // every new word restarts the countdown; when it runs out, the message is sent
  const startSilenceTimer = (text) => {
    clearTimeout(silenceRef.current);
    silenceRef.current = setTimeout(() => {
      cancelVoice();
      sendRef.current(text);
    }, SILENCE_MS);
  };

  // Listens for one phrase. After a pause it starts again, keeping the earlier words.
  // 5 seconds of silence sends the message; tapping stop keeps the text without sending.
  const listen = (previousText) => {
    const recognition = new SpeechRecognition();
    recognition.lang = voiceLang;
    recognition.interimResults = true; // show words while speaking
    recognition.continuous = false; // "true" repeats words on some Android phones

    let text = previousText;
    let heard = false;
    let failed = false;

    recognition.onresult = (e) => {
      heard = true;
      const phrase = Array.from(e.results)
        .map((result) => result[0].transcript)
        .join("");
      text = `${previousText} ${phrase}`.trim().slice(0, 500);
      setInput(text);
      if (!stopRef.current && text) startSilenceTimer(text);
    };
    recognition.onerror = (e) => {
      // silence after some words is normal: keep waiting for the timer
      if (e.error === "no-speech" && previousText) return;
      failed = true;
      if (e.error !== "aborted") {
        clearTimeout(silenceRef.current); // never auto send after an error
        silenceRef.current = null;
        setVoiceError(VOICE_ERRORS[e.error] || "Voice input failed. Please try again.");
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      const waiting = heard || silenceRef.current;
      if (waiting && !failed && !stopRef.current && text.length < 500) {
        listen(text);
      } else {
        setListening(false);
      }
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setListening(true);
    } catch (e) {
      setListening(false);
      setVoiceError("Couldn't start the microphone. Please try again.");
    }
  };

  // mic button: start a new recording (replaces the old text), or stop the current one
  const toggleVoice = () => {
    if (recognitionRef.current) {
      stopRef.current = true;
      clearTimeout(silenceRef.current); // manual stop = do not auto send
      silenceRef.current = null;
      recognitionRef.current.stop();
      return;
    }
    if (loading) return;
    setVoiceError("");
    stopRef.current = false;
    setFromVoice(true);
    listen("");
  };

  const sendMessage = async (text) => {
    const question = (text ?? input).trim();
    if (!question || loading) return;
    cancelVoice();
    setVoiceError("");

    const history = messages
      .filter((m) => !m.intro && !m.error)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, { id: idRef.current++, role: "user", content: question }]);
    setInput("");
    setFromVoice(false);
    setLoading(true);

    try {
      const res = await axios.post(
        `${process.env.REACT_APP_BACKEND_URL}ai-report-chat`,
        { message: question, history },
        { headers: { Authorization: `Bearer ${authToken}` }, timeout: 60000 }
      );
      setMessages((prev) => [
        ...prev,
        {
          id: idRef.current++,
          role: "assistant",
          content: res.data.answer || "",
          reports: res.data.reports || [],
        },
      ]);
    } catch (err) {
      console.error("AI report chat failed:", err);
      setMessages((prev) => [
        ...prev,
        {
          id: idRef.current++,
          role: "assistant",
          error: true,
          content:
            err.response?.data?.message ||
            "Couldn't generate the report right now. Please try again.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  sendRef.current = sendMessage;

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const clearChat = () => {
    cancelVoice();
    setInput("");
    setVoiceError("");
    setFromVoice(false);
    setMessages([INTRO]);
  };

  // Show the AI assistant only to users who have the permission
  let canUseAi = false;
  try {
    canUseAi = authToken ? jwtDecode(authToken).d_ai_assistant === "T" : false;
  } catch (e) {
    canUseAi = false;
  }
  if (!canUseAi) return null;

  return (
    <div className="p-4 transition-all duration-200 bg-white border border-gray-100 shadow-lg rounded-2xl sm:p-7 hover:shadow-xl">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-4 mb-5 border-b border-gray-100">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-orange-500 shrink-0" />
            <h2 className="text-base font-bold text-gray-900 sm:text-lg">AI Report Chat Assistant</h2>
          </div>
          <p className="mt-1 ml-7 text-sm text-gray-400">
            Ask for any sales report in your own words
          </p>
        </div>
        {messages.length > 1 && (
          <button
            onClick={clearChat}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-500 transition border border-gray-200 rounded-lg shrink-0 hover:border-red-200 hover:text-red-500 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        )}
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        className="h-[28rem] p-3 sm:p-4 space-y-5 overflow-y-auto bg-gray-50 rounded-xl"
      >
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex items-start justify-end gap-2">
              <div className="max-w-[85%] px-4 py-2.5 text-sm text-white shadow-sm rounded-2xl rounded-tr-sm bg-gradient-to-br from-orange-500 to-orange-600 whitespace-pre-wrap break-words">
                {m.content}
              </div>
              <div className="flex items-center justify-center w-8 h-8 text-gray-500 bg-white border border-gray-200 rounded-full shrink-0">
                <User className="w-4 h-4" />
              </div>
            </div>
          ) : (
            <div key={m.id} className="flex items-start gap-2">
              <div
                className={`flex items-center justify-center w-8 h-8 text-white rounded-full shrink-0 ${
                  m.error ? "bg-red-500" : "bg-gradient-to-br from-orange-400 to-orange-600"
                }`}
              >
                {m.error ? <AlertCircle className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
              </div>
              <div className="max-w-[92%] min-w-0">
                {m.content && (
                  <div
                    className={`px-4 py-2.5 text-sm bg-white border shadow-sm rounded-2xl rounded-tl-sm whitespace-pre-wrap break-words ${
                      m.error ? "border-red-200 text-red-600" : "border-gray-100 text-gray-700"
                    }`}
                  >
                    {m.content}
                  </div>
                )}
                {m.reports?.map((r, i) => (
                  <ReportCard key={i} report={r} showPdf={m.reports.length === 1} />
                ))}
                {m.reports?.length > 1 && (
                  <button
                    onClick={() => downloadPdf(m.reports)}
                    className="flex items-center justify-center w-full gap-2 px-4 py-2.5 mt-3 text-sm font-semibold text-white transition shadow-md rounded-xl bg-gradient-to-br from-orange-500 to-orange-600 hover:from-orange-600 hover:to-orange-700"
                  >
                    <Download className="w-4 h-4" />
                    Download one PDF ({m.reports.length} reports)
                  </button>
                )}
              </div>
            </div>
          )
        )}

        {loading && (
          <div className="flex items-center gap-2">
            <div className="flex items-center justify-center w-8 h-8 text-white rounded-full bg-gradient-to-br from-orange-400 to-orange-600 shrink-0">
              <Bot className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 px-4 py-2.5 text-sm text-gray-400 bg-white border border-gray-100 shadow-sm rounded-2xl rounded-tl-sm">
              <Loader2 className="w-4 h-4 animate-spin" />
              Preparing your report...
            </div>
          </div>
        )}
      </div>

      {/* Suggestions (only before the first question) */}
      {messages.length === 1 && (
        <div className="flex flex-wrap gap-2 mt-4">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              onClick={() => sendMessage(s)}
              disabled={loading}
              className="px-3 py-1.5 text-xs font-medium text-orange-700 transition border border-orange-200 rounded-full bg-orange-50 hover:bg-orange-100 disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {/* Input: stacked on mobile (full-width text box), one row on larger screens */}
      <div className="flex flex-col gap-2 mt-4 sm:flex-row sm:items-end">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => {
            cancelVoice(); // typing takes over from the mic
            setInput(e.target.value);
            if (!e.target.value) setFromVoice(false);
          }}
          onKeyDown={handleKeyDown}
          rows={1}
          maxLength={500}
          placeholder={listening ? "Listening..." : "Ask about your sales"}
          aria-label="Your question"
          className="w-full min-w-0 px-4 py-3 text-base leading-6 text-gray-700 bg-white border border-gray-200 outline-none resize-none sm:flex-1 sm:text-sm sm:leading-6 rounded-xl focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
        />
        <div className="flex items-center justify-end gap-2">
          {SpeechRecognition && (
            <>
              <select
                value={voiceLang}
                onChange={(e) => setVoiceLang(e.target.value)}
                disabled={listening}
                aria-label="Voice language"
                className="px-2 mr-auto text-xs text-gray-600 bg-white border border-gray-200 outline-none h-11 rounded-xl focus:border-orange-400 sm:mr-0 disabled:opacity-50"
              >
                {VOICE_LANGS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={toggleVoice}
                disabled={loading}
                aria-label={listening ? "Stop listening" : "Speak your question"}
                title={listening ? "Stop listening" : "Speak your question"}
                className={`flex items-center justify-center w-11 h-11 transition border rounded-xl shrink-0 disabled:opacity-40 ${
                  listening
                    ? "bg-red-500 border-red-500 text-white animate-pulse"
                    : "bg-white border-gray-200 text-gray-600 hover:border-orange-300 hover:text-orange-600"
                }`}
              >
                {listening ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => sendMessage()}
            disabled={loading || !input.trim()}
            className="flex items-center justify-center text-white transition shadow-md w-11 h-11 rounded-xl bg-gradient-to-br from-orange-500 to-orange-600 hover:from-orange-600 hover:to-orange-700 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            aria-label="Send"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>

      {fromVoice && input && !voiceError && (
        <p className="mt-2 text-xs text-gray-500">
          {listening
            ? "Listening... sends after 5 seconds of silence. Tap stop to check the text first."
            : "Check the text and edit it if needed, then tap Send. Tap the mic to say it again."}
        </p>
      )}

      {voiceError && (
        <p role="alert" className="mt-2 text-xs text-red-500">
          {voiceError}
        </p>
      )}
    </div>
  );
};

export default AiReportChat;