import { describe, expect, it } from "vitest";
import { launchedPageAppId, launcherExecutable, pageAppArgument } from "./page-app-launch.js";

describe("launchedPageAppId", () => {
  it("reads the app a launcher started on Windows and Linux", () => {
    const argv = ["C:\\GBot\\GBot.exe", pageAppArgument("app_1-B")];
    expect(launchedPageAppId(argv, "win32")).toBe("app_1-B");
    expect(launchedPageAppId(argv, "linux")).toBe("app_1-B");
  });

  it("starts GBot itself on macOS and for an id that is not plain", () => {
    expect(launchedPageAppId(["GBot", "--page-app=app1"], "darwin")).toBeNull();
    expect(launchedPageAppId(["gbot", "--page-app=../app1"], "linux")).toBeNull();
    expect(launchedPageAppId(["gbot", "--page-app="], "linux")).toBeNull();
    expect(launchedPageAppId(["gbot"], "win32")).toBeNull();
  });
});

describe("launcherExecutable", () => {
  it("runs the AppImage when there is one, otherwise GBot's own executable", () => {
    expect(launcherExecutable({ APPIMAGE: "/home/a/GBot.AppImage" }, "/tmp/.mount/gbot")).toBe(
      "/home/a/GBot.AppImage",
    );
    expect(launcherExecutable({}, "/opt/gbot/gbot")).toBe("/opt/gbot/gbot");
  });
});
