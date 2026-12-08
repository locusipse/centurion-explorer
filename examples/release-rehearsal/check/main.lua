local item = json.decode(workflow.input())
workflow.interact("start-"..item.label,json.encode({version=1,type="approval",prompt="Begin the "..item.label.." check?"}))
workflow.sleep("check-"..item.label,3500)
if item.outcome=="fail" then
  return workflow.fail(json.encode({check=item.label,reason="Demo fixture contains a broken link"}))
end
return workflow.complete(json.encode({check=item.label,passed=true}))
