export function workplaceApiFixture(address) {
  const peers = [{ id: "owner-peer", user_id: "netbird-admin", connected: true, ip: address }];
  const groups = [];
  const policies = [];
  const services = [];
  const devices = [];
  const guestRequests = [];
  let vm = null;
  const json = (value) => Response.json(value);
  const pve = (data) => json({ data });
  async function fetchApi(input, options = {}) {
    const url = new URL(input);
    const route = url.pathname;
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.hostname === "bird.example") {
      if (route === "/api/users")
        return json([{ id: "netbird-admin", email: "admin@example.com", status: "active" }]);
      if (route === "/api/peers") return json(peers);
      if (route === "/api/reverse-proxies/domains")
        return json([
          { type: "free", domain: "example.org", validated: true, supports_private: true },
        ]);
      if (route === "/api/reverse-proxies/services" && method === "GET") return json(services);
      if (route === "/api/reverse-proxies/services" && method === "POST") {
        const service = { id: "viewer", ...body };
        services.push(service);
        return json(service);
      }
      if (route.startsWith("/api/reverse-proxies/services/") && method === "DELETE") {
        services.length = 0;
        return json({});
      }
      if (route === "/api/groups" && method === "GET") return json(groups);
      if (route === "/api/groups" && method === "POST") {
        const group = { id: "group-" + groups.length, ...body };
        groups.push(group);
        return json(group);
      }
      if (route.startsWith("/api/groups/")) {
        if (method === "DELETE") {
          const index = groups.findIndex((group) => group.id === route.split("/").at(-1));
          if (index >= 0) groups.splice(index, 1);
        }
        return json({});
      }
      if (route === "/api/policies" && method === "GET") return json(policies);
      if (route === "/api/policies" && method === "POST") {
        const policy = { id: "policy", ...body };
        policies.push(policy);
        return json(policy);
      }
      if (route.startsWith("/api/policies/") && method === "DELETE") {
        policies.length = 0;
        return json({});
      }
      if (route === "/api/setup-keys" && method === "POST")
        return json({ id: "key", key: "one-use" });
      if (route.startsWith("/api/setup-keys/") && method === "DELETE") return json({});
      if (route.startsWith("/api/peers/") && method === "DELETE") {
        peers.splice(1);
        return json({});
      }
    }
    if (url.hostname === "sextant.example") {
      if (route === "/api/v1/devices" && method === "GET") return json(devices);
      if (route === "/api/v1/devices" && method === "POST") {
        devices.push(body);
        return json({ ...body, credential: "device-token" });
      }
      if (route.startsWith("/api/v1/devices/") && method === "DELETE") {
        devices.length = 0;
        return json({});
      }
    }
    if (url.hostname === "pve.example") {
      const p = route.replace("/api2/json", "");
      if (p === "/cluster/resources") return pve(vm ? [vm] : []);
      if (p === "/cluster/nextid") return pve(123);
      if (p.endsWith("/clone")) {
        vm = { name: body.name, vmid: body.newid, status: "stopped" };
        return pve("task");
      }
      if (p.includes("/tasks/") && p.endsWith("/status"))
        return pve({ status: "stopped", exitstatus: "OK" });
      if (p.endsWith("/config")) return pve(vm);
      if (p.endsWith("/status/current")) return pve({ status: vm.status });
      if (p.endsWith("/status/start") || p.endsWith("/status/shutdown")) {
        if (p.endsWith("/shutdown") && body.forceStop !== 0) throw new Error("Unsafe shutdown");
        vm.status = p.endsWith("/start") ? "running" : "stopped";
        return pve("task");
      }
      if (p.endsWith("/agent/ping")) return pve({});
      if (p.endsWith("/agent/file-write")) {
        const request = JSON.parse(body.content);
        guestRequests.push(request);
        if (request.setupKey && peers.length === 1) {
          peers.push({
            id: "vm-peer",
            name: vm.name,
            hostname: "system-host",
            connected: true,
            ip: address,
            dns_label: "vm.netbird.example",
          });
          groups.find((group) => group.name === vm.name + "-vm").peers = [{ id: "vm-peer" }];
        }
        return pve({});
      }
      if (p.endsWith("/agent/exec")) return pve({ pid: 1 });
      if (p.endsWith("/agent/exec-status")) return pve({ exited: true, exitcode: 0 });
      if (p.endsWith("/qemu/123") && method === "DELETE") {
        vm = null;
        return pve("task");
      }
    }
    throw new Error("Unexpected fixture request " + method + " " + url.hostname + route);
  }
  return {
    fetchApi,
    peers,
    groups,
    policies,
    devices,
    guestRequests,
    get vm() {
      return vm;
    },
  };
}
