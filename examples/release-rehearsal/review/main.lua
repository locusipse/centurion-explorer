local function approval(key, prompt)
  workflow.interact(key, json.encode({version=1,type="approval",prompt=prompt}))
end
local function pair(key, a, b, outcome)
  return workflow.children(key, {
    workflow="check", concurrency=2, on_failure="collect_all",
    items={
      {key=a,input=json.encode({label=a,outcome="pass"})},
      {key=b,input=json.encode({label=b,outcome=outcome})}
    }
  })
end
approval("launch-review", "Start the release rehearsal?")
local first = pair("validate-release", "schema", "links", "fail")
approval("review-findings", "One link check failed. Approve a second verification pass?")
local second = pair("verify-fix", "site", "assets", "pass")
return workflow.complete(json.encode({initial_passes=first.succeeded,initial_failures=#first.failures,verified=second.succeeded}))
