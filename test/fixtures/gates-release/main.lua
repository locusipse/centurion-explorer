-- One gate of the kind the input's mode names, for the test against a released Centurion. No model is called.
local wf = require("centurion.workflow")
local mode = json.decode(workflow.input()).mode

if mode == "approval" then
  local approved = wf.gate("review", "Review the plan before the build step")
  return wf.finish({ approved = approved })
elseif mode == "choice" then
  return wf.finish({ colour = wf.ask("colour", "Which colour?", { choices = { "red", "blue" } }) })
end
return wf.finish({ why = wf.ask("why", "Why that colour?") })
