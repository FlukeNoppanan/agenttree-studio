import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import { api, type LiveEvent } from "@/lib/api"
import { summarizeFiveStepProgress } from "@/lib/chat-activity"
import { ChatRunActivity } from "@/components/chat-run-activity"
import { ChatTeamLifecycle } from "@/components/chat-team-lifecycle"
import { UserChatPage } from "@/pages/user-chat"
import { ProductExperience, useChatFirst } from "./experience"

const auth = vi.hoisted(() => ({
  user: {
    id: "user-cf",
    username: "owner",
    is_admin: true,
    is_primary_admin: true,
    permissions: [
      "use_trees",
      "manage_trees_agents",
      "view_executions",
      "manage_providers_models",
      "manage_tools_mcp",
      "manage_secrets",
    ],
  },
  setUser: vi.fn(),
  can: (_permission: string) => true,
}))

vi.mock("@/auth", () => ({ useAuth: () => auth }))

function HomeGate() {
  return useChatFirst() ? <UserChatPage /> : <div data-testid="legacy-home">Legacy Workspace</div>
}

const todayIso = new Date().toISOString()
const earlierIso = new Date(Date.now() - 5 * 86_400_000).toISOString()

beforeEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  auth.user.is_admin = true
  auth.can = () => true
  await i18n.changeLanguage("en")
  vi.spyOn(api, "workspaceCatalog").mockResolvedValue({
    trees: [],
    cli_download: null,
    cli_version: "0.1.0",
  })
  vi.spyOn(api, "chatHistory").mockResolvedValue({
    items: [
      { id: "room-today", tree_id: null, title: "Retail sales analysis", updated_at: todayIso, available: true },
      { id: "room-old", tree_id: null, title: "Quarterly roadmap", updated_at: earlierIso, available: true },
    ],
    next_offset: null,
  })
  vi.spyOn(api, "assistantModels").mockResolvedValue({
    models: [
      { id: "ollama-qwen", label: "Qwen3 Local", provider_type: "ollama", local: true },
      { id: "cloud-gpt", label: "Cloud Model", provider_type: "openai", local: false },
    ],
    default_model_id: null,
  })
})

afterEach(() => {
  localStorage.clear()
})

it("defaults / to Chat-First experience and preserves ?layout=legacy fallback", async () => {
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<ProductExperience loading={null} />}>
          <Route index element={<HomeGate />} />
          <Route path="chat" element={<UserChatPage />} />
          <Route path="workspace" element={<HomeGate />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

  expect(await screen.findByRole("heading", { name: "What would you like to work on?" })).toBeInTheDocument()
  expect(screen.queryByTestId("legacy-home")).not.toBeInTheDocument()
})

it("renders clean sidebar with New Chat, inline chat history, core nav, and collapsed More / Admin", async () => {
  const { container } = render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<ProductExperience loading={null} />}>
          <Route index element={<UserChatPage />} />
          <Route path="chat" element={<UserChatPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

  const sidebar = await screen.findByRole("complementary", { name: "Product navigation" })
  expect(within(sidebar).getByRole("link", { name: "New chat" })).toHaveAttribute("href", "/chat")
  expect(await within(sidebar).findByRole("button", { name: "Retail sales analysis" })).toBeInTheDocument()
  expect(within(sidebar).getByRole("button", { name: "Quarterly roadmap" })).toBeInTheDocument()

  // Core navigation items
  expect(within(sidebar).getByRole("link", { name: "Teams" })).toHaveAttribute("href", "/trees")
  expect(within(sidebar).getByRole("link", { name: "Runs" })).toHaveAttribute("href", "/executions")
  expect(within(sidebar).getByRole("link", { name: "Providers & Tools" })).toHaveAttribute("href", "/providers")
  expect(within(sidebar).getByRole("link", { name: "Tools" })).toHaveAttribute("href", "/tools")
  expect(within(sidebar).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/preferences")

  // Secondary/admin links live inside a collapsed <details>
  const moreSummary = within(sidebar).getByText("More / Admin")
  const details = moreSummary.closest("details")!
  expect(details).not.toHaveAttribute("open")
  expect(within(details).getByRole("link", { name: "Classic workspace" })).toHaveAttribute("href", "/workspace?layout=legacy")

  // Sidebar collapse button toggles data-compact
  const shell = container.querySelector(".cf-shell")!
  expect(shell).toHaveAttribute("data-compact", "false")
  fireEvent.click(screen.getByRole("button", { name: "Product navigation" }))
  expect(shell).toHaveAttribute("data-compact", "true")
})

it("places Model Selector in the Top Bar, switches models, and saves default without composer clutter", async () => {
  const saveDefault = vi.spyOn(api, "saveAssistantPreference").mockResolvedValue({ default_model_id: "ollama-qwen" })

  const { container } = render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<ProductExperience loading={null} />}>
          <Route index element={<UserChatPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

  const header = await screen.findByRole("banner")
  const pill = await within(header).findByRole("button", { name: "Primary Assistant model" })
  expect(pill).toHaveTextContent("Automatic model")
  expect(container.querySelector(".chat-assistant-settings")).not.toBeInTheDocument()

  fireEvent.click(pill)
  const listbox = await within(header).findByRole("listbox", { name: "Primary Assistant model" })
  fireEvent.click(within(listbox).getByRole("option", { name: /Qwen3 Local/ }))
  expect(pill).toHaveTextContent("Qwen3 Local")
  expect(pill).toHaveTextContent("Local")

  fireEvent.click(pill)
  const reopened = await within(header).findByRole("listbox", { name: "Primary Assistant model" })
  fireEvent.click(within(reopened).getByRole("button", { name: "Use as default" }))
  await waitFor(() => expect(saveDefault).toHaveBeenCalledWith("ollama-qwen"))
})

it("shows centered Provider Empty State when no models are connected and supports Retry", async () => {
  const modelsSpy = vi.spyOn(api, "assistantModels").mockResolvedValue({ models: [], default_model_id: null })

  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<ProductExperience loading={null} />}>
          <Route index element={<UserChatPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

  expect(await screen.findByRole("heading", { name: "Connect an AI provider to start chatting" })).toBeInTheDocument()
  expect(screen.getByRole("link", { name: /Connect AI Provider/ })).toHaveAttribute("href", "/providers")
  expect(screen.getByRole("textbox", { name: "Your message" })).toBeDisabled()

  fireEvent.click(screen.getByRole("button", { name: "Check again" }))
  await waitFor(() => expect(modelsSpy).toHaveBeenCalledTimes(2))
})

it("renders 5-step Codex-style Progress Bubble for active runs, provider waits, and team lifecycle", async () => {
  const mkEvent = (sequence: number, type: string, metadata = {}): LiveEvent => ({
    sequence,
    type,
    agent_id: "agent-1",
    agent_name: "Analyst",
    payload: { metadata },
    created_at: "2026-12-21T07:00:00Z",
  })

  const events: LiveEvent[] = [
    mkEvent(1, "execution.started"),
    mkEvent(2, "orchestration.manager_delegation_started"),
    mkEvent(3, "orchestration.tool_execution_started"),
  ]

  const summary = summarizeFiveStepProgress(events, { active: true })
  expect(summary.completedCount).toBe(2)
  expect(summary.steps.map(step => `${step.id}:${step.status}`)).toEqual([
    "understand:completed",
    "organize:completed",
    "work:active",
    "review:pending",
    "answer:pending",
  ])

  const waitingSummary = summarizeFiveStepProgress(
    [...events, mkEvent(4, "provider.wait.started", { traffic_request_id: "req-1" })],
    { active: true },
  )
  expect(waitingSummary.steps[2].status).toBe("waiting")

  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<ProductExperience loading={null} />}>
          <Route
            index
            element={
              <>
                <ChatRunActivity runId="run-42" active events={events} runLinks />
                <ChatTeamLifecycle
                  version={1}
                  canCreate
                  boundTeam={false}
                  privateFiles={false}
                  ready
                  mode="fast"
                  busy={false}
                  authorize={vi.fn()}
                  update={vi.fn()}
                  lifecycle={{
                    id: "lc-1",
                    requirement_version: 1,
                    state: "AWAITING_APPROVAL",
                    phase: "AWAITING_APPROVAL",
                    architect_job_id: "job-1",
                    architect_stage: "team_assembly",
                    team_id: null,
                    team_version_id: null,
                    run_id: null,
                    knowledge_status: "DISABLED",
                    gate_reason: null,
                    preview: { id: "prop-1", name: "Sales Team", agents: [] },
                    error_code: null,
                    missing_requirements: [],
                    can_retry: false,
                    can_continue_research: false,
                    cancel_requested: false,
                  }}
                />
              </>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

  const progressLists = await screen.findAllByRole("list", { name: "Execution progress" })
  expect(progressLists).toHaveLength(2)
  expect(within(progressLists[0]).getByText("Understanding & Planning")).toBeInTheDocument()
  expect(within(progressLists[0]).getByText("Team / Task Organization")).toBeInTheDocument()
  expect(within(progressLists[0]).getByText("Agents Working & Tools")).toBeInTheDocument()
  expect(within(progressLists[0]).getByText("Reviewing & Refining")).toBeInTheDocument()
  expect(within(progressLists[0]).getByText("Synthesizing Final Answer")).toBeInTheDocument()
  expect(screen.getByText("2/5")).toBeInTheDocument()
  expect(screen.getByRole("link", { name: /View run details/ })).toHaveAttribute("href", "/executions/run-42?trace=1")
})
