export const styles = `
@keyframes pending-stage{50%{opacity:.4}}
@media(prefers-reduced-motion:no-preference){.card.Waiting .cardfoot svg{animation:pending-stage 1.6s ease-in-out infinite}}
.gate-commands pre{white-space:pre-wrap;overflow-wrap:anywhere}
.skip-main{position:absolute;z-index:100;left:8px;top:8px;padding:10px;background:var(--pale);color:var(--accent)}.skip-main:not(:focus){clip-path:inset(100%);pointer-events:none}
.evaluations .definition-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}.evaluations .definition-actions>*{min-width:0;max-width:100%}.evaluations .definition-actions>div:has(.launch){flex-basis:100%}.evaluations .editor form{margin-bottom:14px}.evaluations .editor label:not([hidden]){display:block;font-size:13px;margin-top:12px}.evaluations .editor :is(input,textarea,select){display:block;box-sizing:border-box;width:100%;padding:8px;font:inherit;margin:5px 0;background:white;border:1px solid var(--line);border-radius:6px;color:inherit}.evaluations .editor textarea{font-family:monospace;resize:vertical}.evaluations .editor [role=alert]{color:#862b20}.evaluations .editor [hidden]{display:none}
.evaluations .pair label{min-width:0;font-size:12px}.evaluations .pair select,.evaluations .launch select{display:block;width:100%;margin:5px 0}.evaluations [role=status]{margin:12px 0}.evaluations table[aria-label="Live evaluation job"] th{width:36%;vertical-align:top}.evaluations .stage{background:var(--muted);font-weight:600}.evaluations td{vertical-align:top}.evaluations .launch{padding:16px;background:var(--muted);border-radius:10px}.evaluations .launch dl{display:grid;grid-template-columns:minmax(80px,25%) 1fr;gap:8px;font-size:13px}.evaluations dd{margin:0;min-width:0}.evaluations .launcher:not(:empty){margin-bottom:14px}.evaluations .launch .actions{margin-top:12px}.evaluations .results>button{margin:0 8px 10px 0}@media(max-width:640px){.review.evaluations{padding:12px}.review.evaluations .pair{grid-template-columns:minmax(0,1fr)}.review.evaluations table{font-size:12px}}
.evaluations .controls input[type=search]{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:7px;min-width:0}
.evaluations .revision-diff{table-layout:fixed;width:100%}.evaluations .revision-diff td{white-space:pre-wrap;overflow-wrap:anywhere}.evaluations .revisions .revision-diff th{width:34%}.evaluations .revisions .revision-diff th:first-child{width:26%}.evaluations .revision-diff small{display:block}.evaluations [data-compare-revisions]{margin-bottom:10px}
.evaluations .revisions:not(:empty){margin-bottom:14px;overflow-wrap:anywhere}.evaluations .revisions summary{padding:8px 0}.evaluations .revisions th{width:32%;text-align:left;vertical-align:top}.evaluations summary{cursor:pointer;color:var(--accent)}
.evaluations .verdict{font-weight:600}
.evaluations .verdict.pass{color:#125034}
.evaluations .verdict.fail{color:#862b20}
.evaluations table[aria-label="Evaluation comparison"] td+td{border-left:1px solid var(--line);padding-left:8px}.evaluations table[aria-label="Evaluation comparison"] td{padding-right:6px}.evaluations .results [data-outcomes]{margin-top:10px}
.evaluations .check-link{font:inherit;color:var(--accent);text-align:left;background:transparent;border:0;padding:4px 0;white-space:normal;overflow-wrap:anywhere;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.evaluations .check-filter{font-size:13px;margin:12px 0}.evaluations .check-filter label{display:flex;align-items:center;gap:5px}.evaluations .check-filter [role=status]{margin:0}.evaluations tr[hidden]{display:none}.evaluations tr.changed th small{display:block}
.evaluations tr.changed{background:#fff6e7}
.evaluations .check{flex:1;min-width:0}.evaluations .entry button{min-width:0;overflow-wrap:anywhere}.evaluations input{max-width:100%}
.retained{padding:12px 14px;display:grid;gap:6px;overflow-wrap:anywhere;font-size:12px}
.retained select{display:block;width:100%;min-width:0;padding:7px;border:1px solid var(--line);border-radius:6px;background:white;margin:5px 0}
.retained>*{min-width:0}
.retained summary{cursor:pointer;color:var(--dim)}
.retained details code{white-space:normal;overflow-wrap:anywhere}
.retained [role=status]{font-weight:600}
.retained-reader{flex:1;min-height:220px}
.retained-reader .document{padding:12px}

#navcontent{display:flex;flex-direction:column;min-height:0;padding-bottom:8px;scrollbar-gutter:auto}
#runs{flex-grow:2;flex-basis:62%}
#outline{border-top:1px solid var(--line)}
#navcontent .sidehead{margin:5px 0;flex:none;flex-wrap:wrap;gap:4px;padding:6px}
#find{width:100%;border-radius:7px;padding:8px 10px;border:1px solid var(--line);background:white;font:inherit;font-size:12px}
#navcontent nav,.pager{display:flex;align-items:center;flex-wrap:wrap;gap:5px;padding:5px}
#navcontent nav button,#navcontent nav a,.pager button{font-size:12px;padding:5px}
.summary{max-width:760px;padding:20px;margin:auto;overflow-wrap:anywhere}
.summary code,.row.run small{white-space:normal;overflow-wrap:anywhere}
.summary .destination{padding:12px 12px 12px 0}
#runs p,.pager{font-size:12px;color:var(--dim)}
.explorer .views{gap:14px}
.explorer .views .destination{padding-bottom:3px}
.workflows .controls h2{margin:0}
.workflows .controls label{font-size:12px;color:var(--dim)}
.workflows .files{padding:12px 0;border-block:1px solid var(--line);gap:6px}
.workflows .files button{white-space:normal;overflow-wrap:anywhere;height:auto;min-height:34px;text-align:left;flex-wrap:wrap}
.workflows .files small{font-size:11px}
:is(.workflows,.spec-compare) button[aria-pressed=true]{background:var(--tint);color:var(--accent);border-color:var(--accent)}
.workflows .reader{height:clamp(280px,52vh,720px);border-radius:8px;border:1px solid var(--line)}
.workflows .preview>small{margin-top:9px;font-family:monospace}
:is(.workflows,.spec-compare) .diffbox{max-height:54vh;overflow:auto;border-radius:8px;border:1px solid var(--line)}
:is(.workflows,.spec-compare) .diffbox th{position:sticky;top:0;background:var(--muted);padding:10px;font-size:12px}
:is(.workflows,.spec-compare) .diffbox .num{width:42px}
:is(.workflows,.spec-compare) .diffbox td{vertical-align:top;padding:5px;line-height:1.55;font-size:12px}
:is(.workflows,.spec-compare) .diffbox code{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 ui-monospace,monospace}
:is(.workflows,.spec-compare) .diffbox .lineno{text-align:right;color:var(--dim);background:var(--muted);user-select:none}
:is(.workflows,.spec-compare) .diffbox .added{background:#e6f6ed;color:#125034}
:is(.workflows,.spec-compare) .diffbox .removed{background:#fff0ed;color:#862b20}
@media(max-width:700px){:is(.workflows,.spec-compare) .diffbox table:has(th[colspan]){min-width:660px}.review.workflows{padding:12px}}
.gate-controls{border-top:1px solid var(--line);margin-top:12px;padding-top:4px}
.gate-controls .draft{margin-top:10px;padding:14px;background:var(--muted);border-radius:8px;font-size:13px}
.gate-controls textarea{display:block;box-sizing:border-box;margin-top:8px;width:100%;padding:10px;font:inherit;line-height:1.5;resize:vertical;border:1px solid var(--line);border-radius:6px}
.gate-controls .draft dl{display:grid;grid-template-columns:minmax(75px,18%) 1fr;gap:7px}
.gate-controls dt{color:var(--dim)}
.gate-controls dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.gate-controls .actions button{height:auto;min-height:32px;white-space:normal}
.gate-controls .actions .approve,.gate-controls .actions .primary{color:white;background:var(--accent)}
.gate-controls .actions .reject{color:#9d2e20}
.gate-controls .actions .primary.reject{color:white;background:#9d2e20}
.gate-controls [role=alert]{color:#9d2e20}
.gate-controls p:empty{display:none}
.decisions .prompt{white-space:pre-wrap;font-size:14px;line-height:1.6;margin:10px 0}
.decisions .tile header strong{margin:0;font-size:14px}
.decisions button.tile{width:100%}
.workflows input{min-width:0;flex:1 1 220px;max-width:390px;font:inherit;border:1px solid var(--line);border-radius:7px;padding:9px 12px}
.workflows .tile header strong{margin:0;font-size:14px}
.workflows .tile header small{padding:2px 8px;border-radius:6px;background:var(--muted)}
.explorer .event.exact{box-shadow:inset 3px 0 var(--accent);background:var(--tint)}
#navcontent .row.run small{line-height:1.45}
#navcontent .row.run.active{border-left:3px solid var(--accent)}
.card.child{padding:7px 9px;display:flex;flex-direction:column;align-items:stretch;justify-content:center;gap:5px}
.card.child .tileicon,.card.child .tilelabel small{display:none}
.card.child .tilelabel strong{font-size:16px;text-align:center}
.card.child .cardfoot{display:flex;justify-content:center;font-size:12px;gap:3px}
.card.child .cardfoot span{display:none}
.card.child.Failed{border-color:#cc4b45;background:#fff5f4}
.card.child.Completed{border-color:#7cb4a2}
.card.child:hover{border-color:var(--accent);background:var(--pale)}
.explorer #head .views{scrollbar-width:thin}
#inspect>.views{justify-content:space-between;gap:5px;padding:0 12px;flex-wrap:wrap;margin-top:4px}
#inspect>.views button{font-size:12px}
#inspect>.views:has([data-act="tab:Documents"]){display:grid;grid-template-columns:repeat(3,minmax(0,1fr));row-gap:0}
#inspect>.views:has([data-act="tab:Documents"]):has(:nth-child(4):last-child){grid-template-columns:repeat(4,auto)}
#inspect>.views:has([data-act="tab:Documents"]) button{justify-content:center;padding-inline:0}
#inspect .notice{color:var(--dim);font-size:12px;line-height:1.55;background:var(--muted);padding:10px 12px;border-radius:8px;margin:10px 0;overflow-wrap:anywhere}
.call-controls{margin-bottom:12px}
.insbody.payload{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0}
.payload>.reader{flex:1}
.payload .call-controls{padding:10px 14px;margin:0;background:#f7f9fb;border-bottom:1px solid var(--line)}
.attempt{padding:10px;border:1px solid var(--line);border-radius:9px;margin-bottom:12px;overflow-wrap:anywhere}
.attempt.chosen{border-color:var(--accent)}
.attempt>code,.receipt>code{display:block;font-size:11px;color:var(--dim);overflow-wrap:anywhere}
.attempt>.textlink{display:block;margin:6px 0}
.call-row{display:flex;justify-content:flex-start;width:100%;white-space:normal;text-align:left;font-size:12px;padding:8px 6px;margin-top:10px;background:var(--muted);border-radius:6px}
.call-row.active{background:var(--tint);color:var(--accent)}
.attempt small{display:block;margin:6px}
.receipt{margin:16px 0;font-size:12px}
.receipt summary{cursor:pointer;font-weight:600}
.insbody .field>div{overflow-wrap:anywhere;max-width:72%}
.insbody .chunk{justify-content:space-between}
.insbody .snippet{white-space:pre-wrap;overflow-wrap:anywhere}
.payload .filename{font-size:11.5px}
.payload .document.Text pre{white-space:pre-wrap}
#freshness:not(:empty),.waiting{display:flex;align-items:center;gap:6px;color:#865017;background:#fff6e3;padding:7px 9px;border-radius:6px;font-size:12px;margin:7px 0;overflow-wrap:anywhere}
.explorer .timeline{padding-top:0}
.eventbar{position:sticky;top:0;z-index:2;background:white;padding:12px 0 4px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;border-bottom:1px solid var(--line)}
.eventbar input{min-width:110px;flex:1;padding:7px 10px;border:1px solid var(--line);font-size:12px;border-radius:7px}
.eventbar .border{font-size:12px;padding:7px 9px}
.eventbar .active{background:var(--tint);color:var(--accent)}
.eventcount{display:flex;flex-wrap:wrap;align-items:center;width:100%;color:var(--dim);font-size:12px}
#eventPages{display:inline-flex;align-items:center;gap:5px}
.event.failed-event>svg{color:#af392c}
.event{scroll-margin-top:112px}
.empty-events{margin:18px;color:var(--dim)}
.insbody.event-detail{display:flex;flex-direction:column;padding:0}
.event-meta{padding:14px 15px;overflow-wrap:anywhere;flex:none}
.event-meta .field{flex-wrap:wrap;gap:5px;padding:6px 0;margin-bottom:8px}
.event-meta .field>div{max-width:100%}
.event-meta code{font-size:11px}
.event-meta .destination{margin-top:6px}
#eventRecord{border-top:1px solid var(--line);flex:1;min-height:155px}
#eventRecord:not(.reader){padding:15px;color:var(--dim)}
#eventRecord .readbar{padding:8px 14px}
#eventRecord .document{padding:12px}
#eventRecord pre{width:100%}
#eventRecord pre code{white-space:pre-wrap;overflow-wrap:anywhere}
#eventRecord pre aside{display:none}
`;
