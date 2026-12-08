"""MCP protocol integration on a disposable VentureRadar installation."""
import asyncio
import json
import sys
from uuid import uuid4

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def check():
    server = StdioServerParameters(command=sys.executable, args=["-m", "radar.mcp_server"])
    async with stdio_client(server) as (read, write):
        async with ClientSession(read, write) as mcp:
            await mcp.initialize()
            tools = await mcp.list_tools()
            assert len(tools.tools) == 26

            async def tool(name, **args):
                response = await mcp.call_tool(name, arguments=args)
                assert not response.isError, (name, response.content)
                return response.structuredContent or json.loads(response.content[0].text)

            assert (await tool("get_platform_status"))["ok"]
            assert (await tool("get_owner_profile"))["ok"]
            assert (await tool("get_research_capabilities"))["data"]["usesOpenAIKey"] is False
            unknown = await tool("get_research_job", job_id=str(uuid4()))
            assert unknown["status"] == 404

            key = "test-mcp:" + str(uuid4())
            query = {"topic": "Проверка протокола MCP", "limit": 1}
            original = await tool("create_research", query=query, request_key=key, candidate_names=[])
            duplicate = await tool("create_research", query=query, request_key=key, candidate_names=[])
            identifier = original["data"]["id"]
            assert duplicate["data"]["id"] == identifier

            first, second = await asyncio.gather(tool("claim_research_job", job_id=identifier),
                                                 tool("claim_research_job", job_id=identifier))
            winners = [item for item in (first, second) if item["ok"]]
            assert len(winners) == 1
            lease = winners[0]["data"]["leaseToken"]
            assert (await tool("heartbeat_research_job", job_id=identifier, lease_token=lease))["ok"]
            assert (await tool("release_research_job", job_id=identifier, lease_token=lease))["ok"]
            assert (await tool("heartbeat_research_job", job_id=identifier, lease_token=lease))["status"] == 409
            claimed = await tool("claim_research_job", job_id=identifier)
            lease = claimed["data"]["leaseToken"]
            invalid = await mcp.call_tool("submit_research_result", {
                "job_id": identifier, "lease_token": lease, "result": {"candidates": [{"company": "Incomplete"}]}})
            assert invalid.isError
            # Empty result exercises hand-off and idempotence, without introducing any synthetic dossier in LIVE.
            submission = {"job_id": identifier, "lease_token": lease, "result": {"candidates": []}}
            assert (await tool("submit_research_result", **submission))["ok"]
            assert (await tool("submit_research_result", **submission))["ok"]
            assert (await tool("get_research_summary", job_id=identifier))["ok"]
            print("MCP protocol acceptance: 26 tools, claim race, release, invalid input and idempotent submission passed.")


if __name__ == "__main__":
    asyncio.run(check())
