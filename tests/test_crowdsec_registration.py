from pathlib import Path

import yaml


def test_registration_memory_override_is_scoped_to_crowdsec_agent():
    platform = Path(__file__).resolve().parents[1] / "gitops" / "platform"
    resource = "crowdsec/agent-registration-memory.yaml"
    assert resource in yaml.safe_load((platform / "kustomization.yaml").read_text())["resources"]
    policy, binding = yaml.safe_load_all((platform / resource).read_text())
    assert binding["spec"]["policyName"] == policy["metadata"]["name"]
    spec = policy["spec"]
    assert spec["matchConstraints"]["resourceRules"] == [
        {"apiGroups": [""], "apiVersions": ["v1"], "operations": ["CREATE"], "resources": ["pods"]}
    ]
    assert spec["matchConstraints"]["objectSelector"]["matchLabels"] == {
        "k8s-app": "crowdsec",
        "type": "agent",
    }
    scope, default = [condition["expression"] for condition in spec["matchConditions"]]
    assert "request.namespace == 'crowdsec'" in scope
    assert "o.name == 'crowdsec-agent'" in scope
    assert "initContainers[0].name == 'wait-for-lapi-and-register'" in default
    assert "== '50Mi'" in default
    (patch,) = spec["mutations"]
    assert patch["patchType"] == "JSONPatch"
    assert "/spec/initContainers/0/resources/limits/memory" in patch["jsonPatch"]["expression"]
    assert 'value: "256Mi"' in patch["jsonPatch"]["expression"]
