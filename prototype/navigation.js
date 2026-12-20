export const styles = `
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
