import { describe, expect, it } from "vitest";
import { agentJoinLink, parseJoinInput, roomJoinLink } from "./join-link";

describe("parseJoinInput", () => {
  it("邀请链接：认出房间和邀请", () => {
    expect(parseJoinInput(" http://192.168.1.8:8787/#kx001?invite=stx_abc ")).toEqual({
      kind: "room",
      url: "http://192.168.1.8:8787/#kx001?invite=stx_abc",
      origin: "http://192.168.1.8:8787",
      roomId: "kx001",
      hasInvite: true,
    });
    expect(parseJoinInput("https://styx.example.com")).toMatchObject({
      kind: "room",
      hasInvite: false,
    });
  });

  it("styxroom://join 里的邀请链接", () => {
    const invite = "http://10.0.0.2:8787/#kx001?invite=stx_abc";
    expect(parseJoinInput(roomJoinLink(invite))).toMatchObject({ kind: "room", url: invite });
  });

  it("接入命令：npx 和 styx 两种写法、--flag=value 和引号", () => {
    const command =
      "npx --yes styxroom@latest join --server http://10.0.0.2:8787 --room kx001 --name caibao-claude --token sty_abcdefgh123";
    const expected = {
      kind: "agent",
      server: "http://10.0.0.2:8787",
      roomId: "kx001",
      name: "caibao-claude",
      token: "sty_abcdefgh123",
    };
    expect(parseJoinInput(command)).toEqual(expected);
    expect(
      parseJoinInput(
        `styx join --server="http://10.0.0.2:8787" --room=kx001 --name 'caibao-claude' --provider claude --token sty_abcdefgh123`,
      ),
    ).toEqual(expected);
    expect(parseJoinInput(agentJoinLink(expected as never))).toEqual(expected);
  });

  it("不填房间时加入对方的所有房间", () => {
    expect(
      parseJoinInput("styx join --server http://h:8787 --name bot --token abcdefgh1234"),
    ).toEqual({ kind: "agent", server: "http://h:8787", name: "bot", token: "abcdefgh1234" });
  });

  it("可疑或不完整的内容不认", () => {
    expect(parseJoinInput("")).toBeUndefined();
    expect(parseJoinInput("file:///etc/passwd")).toBeUndefined();
    expect(parseJoinInput("javascript:alert(1)")).toBeUndefined();
    expect(parseJoinInput("styx join --server http://h:8787 --name bot")).toBeUndefined();
    expect(
      parseJoinInput(
        "styx join --server http://h:8787 --room ../x --name bot --token sty_12345678",
      ),
    ).toBeUndefined();
    expect(parseJoinInput("styxroom://format")).toBeUndefined();
  });
});
