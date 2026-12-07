from agents import Agent, OpenAIChatCompletionsModel, Runner, set_tracing_disabled
from openai import AsyncOpenAI


def create_agent(client: AsyncOpenAI, model: str) -> Agent:
    set_tracing_disabled(True)
    return Agent(
        name="RepoLens",
        instructions="You are a concise software engineering assistant.",
        model=OpenAIChatCompletionsModel(model=model, openai_client=client),
    )


async def ask_agent(agent: Agent, message: str) -> str:
    result = await Runner.run(agent, message, max_turns=1)
    return result.final_output
