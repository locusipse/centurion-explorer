export const styles = `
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
`;
