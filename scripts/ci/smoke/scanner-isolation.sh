# Scanner isolation checks (ADR 0004), sourced by CI smoke step 24, which also
# runs them against weakened copies of the same `docker inspect` output to
# prove that each one can fail.

# scanner_isolation_failures <docker inspect JSON>: one "::error::" line per
# finding, non-zero if there was any.
scanner_isolation_failures() {
  node -e '
    const container = JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0];
    const host = container.HostConfig;
    let failures = 0;
    const same = (name, actual, expected) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        console.log(`::error::Scanner isolation: ${name} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}.`);
        failures += 1;
      }
    };
    same("NetworkMode", host.NetworkMode, "none");
    same("networks", Object.keys(container.NetworkSettings.Networks ?? {}), ["none"]);
    same("ReadonlyRootfs", host.ReadonlyRootfs, true);
    same("CapDrop", host.CapDrop, ["ALL"]);
    same("CapAdd", host.CapAdd ?? [], []);
    same("SecurityOpt", host.SecurityOpt, ["no-new-privileges:true"]);
    same("Privileged", host.Privileged, false);
    same("PidMode", host.PidMode, "");
    same("User", container.Config.User, "1000:1000");
    same("Memory", host.Memory, 536870912);
    same("NanoCpus", host.NanoCpus, 1000000000);
    same("PidsLimit", host.PidsLimit, 128);
    same("Tmpfs", host.Tmpfs, { "/tmp": "size=64m,mode=1777,nosuid,nodev" });
    same("PortBindings", host.PortBindings ?? {}, {});
    // Exactly these mounts: no secret, no Docker socket, no writable source.
    same("mounts", container.Mounts.map((m) => `${m.Type} ${m.Destination} ${m.RW ? "rw" : "ro"}`).sort(), [
      "bind /workspace/apps ro",
      "bind /workspace/packages ro",
      "volume /run/devmirror-scanner rw",
    ]);
    // Only the image variables and NODE_ENV: no URL, no secret path, no key ID.
    same("environment names", container.Config.Env.map((e) => e.split("=")[0]).sort(), ["NODE_ENV", "NODE_VERSION", "PATH", "YARN_VERSION"]);
    process.exit(failures === 0 ? 0 : 1);
  ' <<< "$1"
}
