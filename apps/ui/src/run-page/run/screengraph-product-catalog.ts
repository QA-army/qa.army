// Canonical product personas, 25 critical user journeys, and crawled screen-graph.v0 catalog
// sourced directly from QA-army/platform#538 (docs/product/personas.yaml, journeys.json, screen-graph-qa-army.json).

import type { ProductJourney, ProductPersona, ScreenGraphV0 } from './screengraph-contracts';

export const CANONICAL_PRODUCT_PERSONAS: readonly ProductPersona[] = [
  {
    "id": "persona_solo_founder_coding_agents",
    "name": "Solo founder shipping with coding agents",
    "context": "Builds and ships a web or mobile product mostly alone, with Cursor, Claude Code or Codex writing much of the code. Has no dedicated QA person and little time to click through flows.",
    "goals": [
      "Know that signup, onboarding and checkout still work after each change.",
      "Get proof without writing or maintaining test scripts.",
      "Start for free, with no credit card."
    ],
    "pains": [
      "Agent-written changes can break flows the founder did not touch.",
      "Manual checking is the bottleneck before every deploy.",
      "User bug reports arrive without enough detail to reproduce."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android"
    ],
    "qa_army_usage": {
      "surfaces": [
        "ui",
        "mcp",
        "cli"
      ],
      "description": "Signs up on the Free plan, describes the first journey in plain English in the app, and later asks a coding agent to run tests through MCP."
    },
    "plan_fit": "Free, then Hobby ($39/mo) when 10 Tests or 100 Runs total are used up.",
    "success_signal": "First plain-English test runs with evidence within the first session, and PR checks catch a regression before merge.",
    "pillars": [
      "continuous_verification",
      "verified_resolution"
    ]
  },
  {
    "id": "persona_engineering_lead_seed_series_a",
    "name": "Engineering lead at a seed or Series A SaaS",
    "context": "Leads a small engineering team shipping many pull requests a week, a growing share of them authored or assisted by coding agents. Owns release quality and review load.",
    "goals": [
      "Have every pull request checked with dynamic and regression tests before merge.",
      "Keep a saved regression suite of critical journeys.",
      "Give reviewers evidence instead of a bare pass or fail."
    ],
    "pains": [
      "Reviewers cannot manually verify every AI-authored change.",
      "Regressions reach production and cause rollbacks.",
      "Flaky checks erode trust in automation."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android",
      "desktop"
    ],
    "qa_army_usage": {
      "surfaces": [
        "ui",
        "cli",
        "api"
      ],
      "description": "Connects the GitHub App and Vercel previews, reviews PR check results and evidence, and uses the CLI in CI."
    },
    "plan_fit": "Startup ($149/mo) for recurring volume across the team.",
    "success_signal": "PR checks run on every pull request, and regressions are caught on the PR rather than in production.",
    "pillars": [
      "continuous_verification",
      "verified_resolution"
    ]
  },
  {
    "id": "persona_developer_verifying_agent_prs",
    "name": "Developer verifying coding-agent pull requests",
    "context": "Writes and reviews code alongside coding agents. Wants the agent to prove a change works in a real browser or on a device before opening or merging a pull request.",
    "goals": [
      "Ask an agent to test a change and get a verdict with evidence.",
      "Reproduce a failing journey locally or from the terminal.",
      "Confirm a fix by rerunning the original test."
    ],
    "pains": [
      "Agent reports of success are not backed by evidence.",
      "Switching between the editor, browser and dashboard slows verification."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android"
    ],
    "qa_army_usage": {
      "surfaces": [
        "cli",
        "mcp"
      ],
      "description": "Uses the qa-army CLI or the hosted MCP at https://mcp.qa.army/mcp from Cursor, Claude Code or Codex to create tests, start runs and read evidence."
    },
    "plan_fit": "Free to evaluate, then Hobby or Startup through the team.",
    "success_signal": "The agent returns a run verdict with screenshots, video and logs attached to the pull request.",
    "pillars": [
      "continuous_verification",
      "verified_resolution"
    ]
  },
  {
    "id": "persona_qa_engineer_regression_owner",
    "name": "QA engineer who owns regression coverage",
    "context": "Responsible for test coverage, regression suites, schedules and bug triage across web, mobile and desktop apps.",
    "goals": [
      "Expand coverage of critical journeys written in plain English.",
      "Schedule recurring checks and review failures with evidence.",
      "Track bugs to verified resolution and keep fixed bugs covered."
    ],
    "pains": [
      "Maintaining scripted suites consumes time that should go to testing.",
      "Failures lack reproduction steps and logs.",
      "Fixed bugs reappear without regression coverage."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android",
      "desktop",
      "mac_app"
    ],
    "qa_army_usage": {
      "surfaces": [
        "ui",
        "cli"
      ],
      "description": "Organizes tests into groups, sets schedules, triages bugs with evidence and reruns tests to verify fixes."
    },
    "plan_fit": "Startup ($149/mo).",
    "success_signal": "Scheduled runs cover the critical journeys, and resolved bugs have a passing rerun as proof.",
    "pillars": [
      "continuous_verification",
      "verified_resolution"
    ]
  },
  {
    "id": "persona_product_designer_experience",
    "name": "Product manager or designer protecting the customer experience",
    "context": "Owns activation, conversion and usability. Cares whether users can accomplish their goals and whether the experience is clear, not only whether features function.",
    "goals": [
      "See how different Personas experience the same journeys.",
      "Review visual evidence of friction, confusing navigation or broken interactions.",
      "Confirm that onboarding leads a new user to the first meaningful outcome."
    ],
    "pains": [
      "A feature can pass functional tests and still frustrate users.",
      "Usability problems are found late, through support tickets or churn."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android"
    ],
    "qa_army_usage": {
      "surfaces": [
        "ui"
      ],
      "description": "Reviews run recordings, screenshots and Persona results in the app, and uses product intelligence findings to prioritize improvements."
    },
    "plan_fit": "Hobby or Startup, usually through the team.",
    "success_signal": "Evidence-backed experience findings lead to a change that is then verified by a rerun.",
    "pillars": [
      "product_intelligence",
      "continuous_verification"
    ]
  },
  {
    "id": "persona_agent_builder_workflow_reliability",
    "name": "AI agent builder checking end-to-end workflows",
    "context": "Builds AI agents that operate web, mobile or desktop products on behalf of users, and needs to know whether those agents can complete multi-step tasks reliably.",
    "goals": [
      "Evaluate whether agents can discover, navigate and complete workflows in a product.",
      "Get an Agent Readiness view with evidence, failed journeys and recommendations.",
      "Run checks from their own agent tooling through MCP or the API."
    ],
    "pains": [
      "Agent failures are hard to reproduce and explain.",
      "Interfaces built for people can be unclear for agents."
    ],
    "platforms_tested": [
      "web",
      "mobile_ios",
      "mobile_android",
      "desktop"
    ],
    "qa_army_usage": {
      "surfaces": [
        "mcp",
        "cli",
        "api"
      ],
      "description": "Connects through the hosted MCP or API, runs agentic workflow checks and reviews Agent Readiness results and evidence."
    },
    "plan_fit": "Startup ($149/mo).",
    "success_signal": "Agent Readiness results show which workflows agents complete and where they fail, with evidence.",
    "pillars": [
      "agent_readiness",
      "product_intelligence"
    ]
  }
];

export const CANONICAL_JOURNEY_TIERS: Readonly<Record<string, readonly string[]>> = {
  "1": [
    "cuj_signup_onboarding_free"
  ],
  "2": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test"
  ],
  "3": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test",
    "cuj_run_with_evidence"
  ],
  "5": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test",
    "cuj_run_with_evidence",
    "cuj_pr_checks_dynamic_regression",
    "cuj_failed_run_to_bug"
  ],
  "10": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test",
    "cuj_run_with_evidence",
    "cuj_pr_checks_dynamic_regression",
    "cuj_failed_run_to_bug",
    "cuj_verify_bug_resolution",
    "cuj_mcp_agent_flow",
    "cuj_cli_agent_flow",
    "cuj_schedule_recurring_checks",
    "cuj_persona_testing"
  ],
  "15": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test",
    "cuj_run_with_evidence",
    "cuj_pr_checks_dynamic_regression",
    "cuj_failed_run_to_bug",
    "cuj_verify_bug_resolution",
    "cuj_mcp_agent_flow",
    "cuj_cli_agent_flow",
    "cuj_schedule_recurring_checks",
    "cuj_persona_testing",
    "cuj_upgrade_paid_plan",
    "cuj_mobile_run",
    "cuj_desktop_mac_run",
    "cuj_regression_suite",
    "cuj_connect_github_vercel"
  ],
  "25": [
    "cuj_signup_onboarding_free",
    "cuj_first_plain_english_test",
    "cuj_run_with_evidence",
    "cuj_pr_checks_dynamic_regression",
    "cuj_failed_run_to_bug",
    "cuj_verify_bug_resolution",
    "cuj_mcp_agent_flow",
    "cuj_cli_agent_flow",
    "cuj_schedule_recurring_checks",
    "cuj_persona_testing",
    "cuj_upgrade_paid_plan",
    "cuj_mobile_run",
    "cuj_desktop_mac_run",
    "cuj_regression_suite",
    "cuj_connect_github_vercel",
    "cuj_screen_graph_explore",
    "cuj_agent_readiness",
    "cuj_returning_signin_rerun",
    "cuj_review_pr_report",
    "cuj_product_intelligence",
    "cuj_invite_teammate",
    "cuj_password_recovery",
    "cuj_free_limit_upgrade_path",
    "cuj_in_app_chat",
    "cuj_oss_self_hosted_first_run"
  ]
};

export const CANONICAL_PRODUCT_JOURNEYS: readonly ProductJourney[] = [
  {
    "id": "cuj_signup_onboarding_free",
    "rank": 1,
    "name": "Sign up free and finish onboarding without a card",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_engineering_lead_seed_series_a",
      "persona_product_designer_experience"
    ],
    "goal": "Create a free QA.army account and Workspace, connect a target app and reach the first prepared Test.",
    "priority": "P0",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "No existing account for the email used.",
      "A reachable target app URL."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_marketing_home",
        "action": "Click 'Start testing for free'.",
        "transition_id": "tr_marketing_home__signup",
        "next_screen_id": "scr_signup"
      },
      {
        "order": 2,
        "screen_id": "scr_signup",
        "action": "Sign up with email, or continue with Google.",
        "transition_id": "tr_signup__confirm",
        "next_screen_id": "scr_confirm"
      },
      {
        "order": 3,
        "screen_id": "scr_confirm",
        "action": "Enter the verification code.",
        "transition_id": "tr_confirm__onboarding_workspace",
        "next_screen_id": "scr_onboarding_workspace"
      },
      {
        "order": 4,
        "screen_id": "scr_onboarding_workspace",
        "action": "Enter a name and Workspace name, then click Next.",
        "transition_id": "tr_onboarding_workspace__onboarding_target",
        "next_screen_id": "scr_onboarding_target"
      },
      {
        "order": 5,
        "screen_id": "scr_onboarding_target",
        "action": "Choose Web, enter the Website URL and click Get Started.",
        "transition_id": "tr_onboarding_target__onboarding_invite",
        "next_screen_id": "scr_onboarding_invite"
      },
      {
        "order": 6,
        "screen_id": "scr_onboarding_invite",
        "action": "Click 'Skip for now'.",
        "transition_id": "tr_onboarding_invite__onboarding_prepare",
        "next_screen_id": "scr_onboarding_prepare"
      },
      {
        "order": 7,
        "screen_id": "scr_onboarding_prepare",
        "action": "Wait until the first Test is prepared and 'Your Test is ready.' appears.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The new user has a Workspace and Project, and the first Test is prepared and ready to run.",
    "success_criteria": [
      "No credit card is requested anywhere on the free path.",
      "The verification code signs the user in.",
      "Onboarding shows steps 1 to 3 and allows skipping the invite.",
      "'Your Test is ready.' modal offers review or run.",
      "The Free plan shows 10 Tests and 100 Runs total."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Onboarding steps follow the recorded onboarding run shown on the homepage. The Google sign-in path goes through /auth/callback instead of /confirm."
  },
  {
    "id": "cuj_first_plain_english_test",
    "rank": 2,
    "name": "Create and run the first Test from plain English",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_developer_verifying_agent_prs",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Describe a user goal in plain English, save it as a Test and run it.",
    "priority": "P0",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "Signed in with a Project that has a target URL.",
      "Journey 1 completed or an existing Workspace."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_onboarding_prepare",
        "action": "Review the prepared Test, or describe the journey in plain English.",
        "transition_id": "tr_onboarding_prepare__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_flow_detail",
        "action": "Edit the plain-English steps and expectations, then save.",
        "transition_id": "tr_flow_detail__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_flow_detail",
        "action": "Click Run Test.",
        "transition_id": "tr_flow_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 4,
        "screen_id": "scr_run_detail",
        "action": "Watch the live run until it reaches a verdict.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "A saved Test written in plain English runs against the target app and ends with a verdict.",
    "success_criteria": [
      "Saving a Test does not start a run by itself.",
      "The run shows step-by-step actions and checks.",
      "The verdict is one of PASSED, FAILED, ERROR or CANCELLED.",
      "The Test appears in the Project Flows list."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_run_with_evidence",
    "rank": 3,
    "name": "Review a run and its evidence",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_qa_engineer_regression_owner",
      "persona_product_designer_experience",
      "persona_developer_verifying_agent_prs"
    ],
    "goal": "Open a finished run and see exactly what happened, step by step.",
    "priority": "P0",
    "pillars": [
      "continuous_verification",
      "verified_resolution"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "At least one completed run in the Project."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_flows",
        "action": "Open the Flow that was run.",
        "transition_id": "tr_project_flows__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_flow_detail",
        "action": "Open the latest run.",
        "transition_id": "tr_flow_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Replay the video, step through screenshots, and open console and network logs.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The user can see the verdict, each step's expected and observed result, and the supporting evidence.",
    "success_criteria": [
      "Each step shows expected versus observed results.",
      "Screenshots, video, console logs and network logs are available for the run.",
      "A FAILED run shows where behavior diverged and how to reproduce it.",
      "An ERROR run deducts 0 Runs."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "reproduction_steps"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_pr_checks_dynamic_regression",
    "rank": 4,
    "name": "Pull request runs dynamic and regression tests",
    "persona_ids": [
      "persona_engineering_lead_seed_series_a",
      "persona_developer_verifying_agent_prs",
      "persona_solo_founder_coding_agents"
    ],
    "goal": "Have every pull request checked with saved regression tests and diff-derived dynamic tests before merge.",
    "priority": "P0",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "github",
      "ui"
    ],
    "preconditions": [
      "QA.army GitHub App installed on the repository.",
      "Vercel preview deployments connected.",
      "At least one saved regression Test."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_github_pull_request",
        "action": "Open or update a pull request.",
        "transition_id": "tr_github_pull_request__vercel_preview",
        "next_screen_id": "scr_vercel_preview"
      },
      {
        "order": 2,
        "screen_id": "scr_vercel_preview",
        "action": "QA.army starts regression and dynamic tests against the matching preview.",
        "transition_id": "tr_vercel_preview__github_pull_request",
        "next_screen_id": "scr_github_pull_request"
      },
      {
        "order": 3,
        "screen_id": "scr_github_pull_request",
        "action": "Open the QA.army check or report link.",
        "transition_id": "tr_github_pull_request__pull_requests",
        "next_screen_id": "scr_pull_requests"
      },
      {
        "order": 4,
        "screen_id": "scr_pull_requests",
        "action": "Review dynamic and regression results and recordings.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The pull request shows a QA.army check with regression and dynamic test results and evidence.",
    "success_criteria": [
      "Both saved regression Tests and dynamic Tests derived from the PR diff run.",
      "Results are tied to the PR head commit and its preview.",
      "Failures link to run evidence.",
      "The check reports the exact verdict."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "github_check_status",
      "pr_report"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Dynamic and regression tests on every PR are live, verified on landing-marketing PRs #37 and #38."
  },
  {
    "id": "cuj_failed_run_to_bug",
    "rank": 5,
    "name": "A failed run becomes a tracked bug with evidence",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_engineering_lead_seed_series_a",
      "persona_developer_verifying_agent_prs"
    ],
    "goal": "Find a failure, see it tracked as a bug, and understand what broke and how to reproduce it.",
    "priority": "P0",
    "pillars": [
      "verified_resolution"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A run that ends FAILED."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_run_detail",
        "action": "Open the failed run and inspect the failing step.",
        "transition_id": "tr_run_detail__project_bugs",
        "next_screen_id": "scr_project_bugs"
      },
      {
        "order": 2,
        "screen_id": "scr_project_bugs",
        "action": "Open the bug created from the failure.",
        "transition_id": "tr_project_bugs__bug_detail",
        "next_screen_id": "scr_bug_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_bug_detail",
        "action": "Review severity, evidence, reproduction steps and affected journey.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The failure is tracked as a bug with evidence and reproduction steps.",
    "success_criteria": [
      "Failing runs are ingested into the Project bugs.",
      "The bug shows classification and priority (P0 to P3).",
      "Evidence and reproduction steps are attached.",
      "The bug links back to the run that found it."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "reproduction_steps",
      "bug_record"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_verify_bug_resolution",
    "rank": 6,
    "name": "Verify a fix by rerunning the original Test",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_developer_verifying_agent_prs",
      "persona_engineering_lead_seed_series_a"
    ],
    "goal": "After a fix, rerun the original Test and confirm the bug is resolved.",
    "priority": "P1",
    "pillars": [
      "verified_resolution",
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "An open bug linked to a failed Test.",
      "A proposed fix, optionally as a draft fix PR."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_bug_detail",
        "action": "Start the fix flow or rerun the original Test against the fix.",
        "transition_id": "tr_bug_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_run_detail",
        "action": "Wait for the rerun verdict and compare with the failed run.",
        "transition_id": "tr_run_detail__bug_detail",
        "next_screen_id": "scr_bug_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_bug_detail",
        "action": "Mark the bug resolved if the rerun passes, and keep the Test as regression coverage.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The bug is resolved only when the rerun of the original Test passes, with before-and-after evidence.",
    "success_criteria": [
      "The rerun uses the original Test.",
      "Before-and-after evidence is available.",
      "A passing rerun supports marking the bug resolved.",
      "The Test remains in regression coverage."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "before_after_evidence"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Opt-in Verified Fix Draft PRs reproduce the failure, rerun green and open a draft PR for human merge."
  },
  {
    "id": "cuj_mcp_agent_flow",
    "rank": 7,
    "name": "Coding agent verifies a change through the hosted MCP",
    "persona_ids": [
      "persona_developer_verifying_agent_prs",
      "persona_solo_founder_coding_agents",
      "persona_agent_builder_workflow_reliability"
    ],
    "goal": "Connect a coding agent to QA.army over MCP and have it create, run and read a Test.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "mcp",
      "ui"
    ],
    "preconditions": [
      "A QA.army account.",
      "A coding agent that supports remote MCP."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_mcp",
        "action": "Copy the hosted MCP endpoint https://mcp.qa.army/mcp and add it to the agent.",
        "transition_id": "tr_project_mcp__agent_chat",
        "next_screen_id": "scr_agent_chat"
      },
      {
        "order": 2,
        "screen_id": "scr_agent_chat",
        "action": "Start the connection; the agent opens MCP authorization.",
        "transition_id": "tr_agent_chat__mcp_authorize",
        "next_screen_id": "scr_mcp_authorize"
      },
      {
        "order": 3,
        "screen_id": "scr_mcp_authorize",
        "action": "Sign in and approve access.",
        "transition_id": "tr_mcp_authorize__agent_chat",
        "next_screen_id": "scr_agent_chat"
      },
      {
        "order": 4,
        "screen_id": "scr_agent_chat",
        "action": "Ask the agent to create and run a Test for a journey.",
        "transition_id": "tr_agent_chat__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 5,
        "screen_id": "scr_run_detail",
        "action": "Open the run the agent started and review the verdict and evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The coding agent runs a Test through MCP and returns the verdict with a link to the run evidence.",
    "success_criteria": [
      "OAuth authorization completes and the agent is listed as connected.",
      "The agent reports the exact server verdict.",
      "The run is visible in the app with evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "mcp_tool_transcript"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_cli_agent_flow",
    "rank": 8,
    "name": "Run and inspect Tests from the qa-army CLI",
    "persona_ids": [
      "persona_developer_verifying_agent_prs",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Install the CLI, register an agent identity, run a Test and read its evidence from the terminal.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "cli",
      "ui"
    ],
    "preconditions": [
      "Node.js installed.",
      "A QA.army account email."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_cli_terminal",
        "action": "Install @qa-army/cli and run 'qa-army auth agent-register --email <login-email>'.",
        "transition_id": "tr_cli_terminal__agent_claim",
        "next_screen_id": "scr_agent_claim"
      },
      {
        "order": 2,
        "screen_id": "scr_agent_claim",
        "action": "Claim the agent identity in the browser.",
        "transition_id": "tr_agent_claim__cli_terminal",
        "next_screen_id": "scr_cli_terminal"
      },
      {
        "order": 3,
        "screen_id": "scr_cli_terminal",
        "action": "Run 'qa-army tests run --test tst_... --wait --json'.",
        "transition_id": "tr_cli_terminal__cli_terminal",
        "next_screen_id": "scr_cli_terminal"
      },
      {
        "order": 4,
        "screen_id": "scr_cli_terminal",
        "action": "Fetch evidence with 'qa-army runs evidence'.",
        "transition_id": "tr_cli_terminal__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 5,
        "screen_id": "scr_run_detail",
        "action": "Open the run link to review evidence in the app.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The CLI run finishes with a verdict, and evidence can be read from the terminal or the app.",
    "success_criteria": [
      "Credentials stay in the OS keyring and are not printed.",
      "The CLI returns the exact verdict.",
      "Evidence is retrievable for the run."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "cli_json_output"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_schedule_recurring_checks",
    "rank": 9,
    "name": "Schedule recurring checks of a critical journey",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_engineering_lead_seed_series_a",
      "persona_solo_founder_coding_agents"
    ],
    "goal": "Keep verifying a critical journey on a schedule, even when no code changes.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui",
      "api"
    ],
    "preconditions": [
      "A saved Test.",
      "A plan that includes recurring schedules (assumption: paid plans)."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_flow_detail",
        "action": "Open the Test to schedule.",
        "transition_id": "tr_flow_detail__project_schedules",
        "next_screen_id": "scr_project_schedules"
      },
      {
        "order": 2,
        "screen_id": "scr_project_schedules",
        "action": "Create a schedule with an interval and save.",
        "transition_id": "tr_project_schedules__project_schedules",
        "next_screen_id": "scr_project_schedules"
      },
      {
        "order": 3,
        "screen_id": "scr_project_schedules",
        "action": "Wait for a scheduled run, then open it.",
        "transition_id": "tr_project_schedules__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 4,
        "screen_id": "scr_run_detail",
        "action": "Review the scheduled run verdict and evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The Test runs on the schedule and each scheduled run has a verdict and evidence.",
    "success_criteria": [
      "The schedule is saved and listed.",
      "Runs start at the scheduled interval.",
      "Scheduled runs appear in the runs list with evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "schedule_record"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Schedules support intervals from 1 to 10,080 minutes via UI and API (llms.txt)."
  },
  {
    "id": "cuj_persona_testing",
    "rank": 10,
    "name": "Test a journey as different Personas",
    "persona_ids": [
      "persona_product_designer_experience",
      "persona_qa_engineer_regression_owner",
      "persona_engineering_lead_seed_series_a"
    ],
    "goal": "Run the same journey as different user types, roles or plans and compare their experience.",
    "priority": "P1",
    "pillars": [
      "product_intelligence",
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A saved Test.",
      "Test accounts for at least two Personas."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_test_accounts",
        "action": "Add or review test accounts for each Persona.",
        "transition_id": "tr_test_accounts__personas",
        "next_screen_id": "scr_personas"
      },
      {
        "order": 2,
        "screen_id": "scr_personas",
        "action": "Select the Personas to test with.",
        "transition_id": "tr_personas__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_flow_detail",
        "action": "Run the Test for the selected Personas.",
        "transition_id": "tr_flow_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 4,
        "screen_id": "scr_run_detail",
        "action": "Compare Persona audit results and evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "Each Persona has its own result and evidence for the journey.",
    "success_criteria": [
      "Runs use the selected Persona's test account.",
      "Results are shown per Persona.",
      "Differences between Personas are visible with evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "persona_audit_results"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_upgrade_paid_plan",
    "rank": 11,
    "name": "Upgrade: CTA, email and address form, confirmation",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_engineering_lead_seed_series_a",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Choose a paid plan, submit email and billing address, and see the confirmation.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "marketing",
      "ui"
    ],
    "preconditions": [
      "Signed in on the Free plan, or visiting the pricing page."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_pricing",
        "action": "Click 'Get started' or 'Upgrade' on Hobby or Startup.",
        "transition_id": "tr_pricing__usage_billing",
        "next_screen_id": "scr_usage_billing"
      },
      {
        "order": 2,
        "screen_id": "scr_usage_billing",
        "action": "Choose the paid plan and open billing details.",
        "transition_id": "tr_usage_billing__paid_plan_form",
        "next_screen_id": "scr_paid_plan_form"
      },
      {
        "order": 3,
        "screen_id": "scr_paid_plan_form",
        "action": "Enter email and billing address, then submit.",
        "transition_id": "tr_paid_plan_form__paid_plan_confirmation",
        "next_screen_id": "scr_paid_plan_confirmation"
      },
      {
        "order": 4,
        "screen_id": "scr_paid_plan_confirmation",
        "action": "Read the confirmation popup.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The form accepts email and billing address, and a confirmation popup is shown after submit.",
    "success_criteria": [
      "The CTA uses 'Upgrade' or 'Get started'.",
      "The form asks for email and billing address.",
      "After submit, the confirmation popup is shown.",
      "No card payment is taken in this flow."
    ],
    "evidence": [
      "screenshot_per_step",
      "network_logs",
      "analytics_events"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Analytics to check: paid_plan_cta_click, paid_plan_form_view, paid_plan_form_submit, paid_plan_form_success, paid_plan_form_error. On live main, pricing CTAs link to app.qa.army/login?plan=..., and the in-app confirmation reads 'Billing details received'. Final confirmation wording is an open question."
  },
  {
    "id": "cuj_mobile_run",
    "rank": 12,
    "name": "Run a journey on iOS or Android",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_developer_verifying_agent_prs",
      "persona_solo_founder_coding_agents"
    ],
    "goal": "Verify a critical journey in a native mobile app.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A mobile build uploaded or available to the Project.",
      "A mobile Test."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_onboarding_target",
        "action": "Choose Mobile App and provide the build.",
        "transition_id": "tr_onboarding_target__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_flow_detail",
        "action": "Write or review the mobile Test in plain English and run it.",
        "transition_id": "tr_flow_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Watch the device run and review the verdict and evidence.",
        "transition_id": "tr_run_detail__target_mobile",
        "next_screen_id": "scr_target_mobile"
      },
      {
        "order": 4,
        "screen_id": "scr_target_mobile",
        "action": "Confirm the expected outcome in the mobile app from the evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The mobile run completes with a verdict and device evidence.",
    "success_criteria": [
      "The run executes on an iOS simulator or Android emulator or device.",
      "Screenshots and video show the mobile screens.",
      "The verdict reflects whether the user goal was achieved."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict"
    ],
    "platforms": [
      "mobile_ios",
      "mobile_android"
    ],
    "notes": "Per Niranjan, mobile testing is available on every plan. Build upload location is an assumption."
  },
  {
    "id": "cuj_desktop_mac_run",
    "rank": 13,
    "name": "Run a journey in a desktop or Mac app",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_developer_verifying_agent_prs"
    ],
    "goal": "Verify a critical journey in a desktop or Mac app.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A desktop or Mac app build available to the Project.",
      "A desktop Test."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_flows",
        "action": "Create or open a desktop Test.",
        "transition_id": "tr_project_flows__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_flow_detail",
        "action": "Run the desktop Test.",
        "transition_id": "tr_flow_detail__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Review the verdict and evidence.",
        "transition_id": "tr_run_detail__target_desktop",
        "next_screen_id": "scr_target_desktop"
      },
      {
        "order": 4,
        "screen_id": "scr_target_desktop",
        "action": "Confirm the expected outcome in the desktop app from the evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The desktop or Mac run completes with a verdict and evidence.",
    "success_criteria": [
      "The run executes on the desktop or Mac target.",
      "Screenshots and video show the app screens.",
      "The verdict reflects whether the user goal was achieved."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict"
    ],
    "platforms": [
      "desktop",
      "mac_app"
    ],
    "notes": "Per Niranjan, desktop and Mac app testing are available on every plan; live pricing lists desktop only on Boost. The platforms workstream on #535 is auditing which runners exist today."
  },
  {
    "id": "cuj_regression_suite",
    "rank": 14,
    "name": "Save critical journeys as a regression suite",
    "persona_ids": [
      "persona_qa_engineer_regression_owner",
      "persona_engineering_lead_seed_series_a"
    ],
    "goal": "Group saved Tests for critical journeys and run them together as regression coverage.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui",
      "cli"
    ],
    "preconditions": [
      "Several saved Tests."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_flows",
        "action": "Select Tests for critical journeys.",
        "transition_id": "tr_project_flows__flow_detail",
        "next_screen_id": "scr_flow_detail"
      },
      {
        "order": 2,
        "screen_id": "scr_flow_detail",
        "action": "Add the Test to a Test Group.",
        "transition_id": "tr_flow_detail__project_flows",
        "next_screen_id": "scr_project_flows"
      },
      {
        "order": 3,
        "screen_id": "scr_project_flows",
        "action": "Run the group.",
        "transition_id": "tr_project_flows__workspace_runs",
        "next_screen_id": "scr_workspace_runs"
      },
      {
        "order": 4,
        "screen_id": "scr_workspace_runs",
        "action": "Open each run and review verdicts.",
        "transition_id": "tr_workspace_runs__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 5,
        "screen_id": "scr_run_detail",
        "action": "Review the verdict and evidence for each Test in the suite.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The regression suite runs together and each Test reports a verdict with evidence.",
    "success_criteria": [
      "Tests can be grouped.",
      "A group run starts runs for its Tests.",
      "Results are visible per Test."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_connect_github_vercel",
    "rank": 15,
    "name": "Connect GitHub and Vercel for PR checks",
    "persona_ids": [
      "persona_engineering_lead_seed_series_a",
      "persona_developer_verifying_agent_prs",
      "persona_solo_founder_coding_agents"
    ],
    "goal": "Set up the GitHub App and preview deployments so PR checks can run.",
    "priority": "P1",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui",
      "github"
    ],
    "preconditions": [
      "Admin access to the GitHub repository.",
      "A Vercel project with preview deployments."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_integrations",
        "action": "Open Integrations and choose GitHub.",
        "transition_id": "tr_project_integrations__github_app_install",
        "next_screen_id": "scr_github_app_install"
      },
      {
        "order": 2,
        "screen_id": "scr_github_app_install",
        "action": "Install the QA.army GitHub App on the repository.",
        "transition_id": "tr_github_app_install__project_integrations",
        "next_screen_id": "scr_project_integrations"
      },
      {
        "order": 3,
        "screen_id": "scr_project_integrations",
        "action": "Connect Vercel preview deployments.",
        "transition_id": "tr_project_integrations__project_integrations",
        "next_screen_id": "scr_project_integrations"
      },
      {
        "order": 4,
        "screen_id": "scr_project_integrations",
        "action": "Confirm the connection status.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The repository and previews are connected, and new pull requests trigger QA.army checks.",
    "success_criteria": [
      "GitHub shows the app installed on the repository.",
      "Integrations shows the connection as active.",
      "The next pull request receives a QA.army check."
    ],
    "evidence": [
      "screenshot_per_step",
      "integration_status"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Setup is done in the UI today."
  },
  {
    "id": "cuj_screen_graph_explore",
    "rank": 16,
    "name": "Explore the screen graph of an app",
    "persona_ids": [
      "persona_product_designer_experience",
      "persona_qa_engineer_regression_owner",
      "persona_engineering_lead_seed_series_a"
    ],
    "goal": "See the app as a map of screens and transitions, with evidence attached.",
    "priority": "P2",
    "pillars": [
      "product_intelligence",
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A Project with completed runs or a crawl."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_flows",
        "action": "Open the screen graph or coverage view.",
        "transition_id": "tr_project_flows__screen_graph",
        "next_screen_id": "scr_screen_graph"
      },
      {
        "order": 2,
        "screen_id": "scr_screen_graph",
        "action": "Select a screen node to view its evidence.",
        "transition_id": "tr_screen_graph__screen_graph",
        "next_screen_id": "scr_screen_graph"
      },
      {
        "order": 3,
        "screen_id": "scr_screen_graph",
        "action": "Follow a transition to the next screen and see which journeys cover it.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The user sees screens as nodes, transitions as edges and evidence on each, plus uncovered areas.",
    "success_criteria": [
      "Nodes correspond to distinct screens.",
      "Edges correspond to observed transitions.",
      "Evidence is attached to screens."
    ],
    "evidence": [
      "screenshot_per_screen",
      "screen_graph_export"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Depends on the screen-graph workstream on #535. Provisional."
  },
  {
    "id": "cuj_agent_readiness",
    "rank": 17,
    "name": "Check Agent Readiness of a product",
    "persona_ids": [
      "persona_agent_builder_workflow_reliability",
      "persona_product_designer_experience",
      "persona_developer_verifying_agent_prs"
    ],
    "goal": "Learn how effectively an AI agent can understand, navigate and complete goals in the product.",
    "priority": "P2",
    "pillars": [
      "agent_readiness"
    ],
    "surfaces": [
      "ui",
      "mcp"
    ],
    "preconditions": [
      "A Project with runs or an Agent Readiness evaluation."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_project_flows",
        "action": "Open Agent Readiness results.",
        "transition_id": "tr_project_flows__agent_readiness",
        "next_screen_id": "scr_agent_readiness"
      },
      {
        "order": 2,
        "screen_id": "scr_agent_readiness",
        "action": "Review dimension scores, failed journeys and recommendations.",
        "transition_id": "tr_agent_readiness__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Open the evidence for a failed agent journey.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "Agent Readiness results show dimension scores with supporting evidence and failed journeys.",
    "success_criteria": [
      "Results include evidence, not only a number.",
      "Failed journeys are listed.",
      "Recommendations are tied to observed behavior."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "agent_readiness_report"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Availability and placement of Agent Readiness in the app are not confirmed on main (assumption)."
  },
  {
    "id": "cuj_returning_signin_rerun",
    "rank": 18,
    "name": "Sign back in and rerun a saved Test",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_qa_engineer_regression_owner",
      "persona_developer_verifying_agent_prs"
    ],
    "goal": "Return to QA.army, find a saved Test and rerun it.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "An existing account with saved Tests."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_login",
        "action": "Sign in with email or Google.",
        "transition_id": "tr_login__dashboard",
        "next_screen_id": "scr_dashboard"
      },
      {
        "order": 2,
        "screen_id": "scr_dashboard",
        "action": "Open the Project.",
        "transition_id": "tr_dashboard__project_flows",
        "next_screen_id": "scr_project_flows"
      },
      {
        "order": 3,
        "screen_id": "scr_project_flows",
        "action": "Open a saved Test and rerun it.",
        "transition_id": "tr_project_flows__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 4,
        "screen_id": "scr_run_detail",
        "action": "Compare the new verdict with the previous run.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The returning user reruns a saved Test and sees the new verdict and evidence.",
    "success_criteria": [
      "Sign-in returns the user to the dashboard.",
      "Saved Tests are listed.",
      "The rerun produces a new run with evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_review_pr_report",
    "rank": 19,
    "name": "Review a PR report with dynamic test recordings",
    "persona_ids": [
      "persona_engineering_lead_seed_series_a",
      "persona_developer_verifying_agent_prs",
      "persona_product_designer_experience"
    ],
    "goal": "Understand what a pull request changed for users by reviewing its QA.army report.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "github",
      "ui"
    ],
    "preconditions": [
      "A pull request with a completed QA.army check."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_github_pull_request",
        "action": "Open the QA.army report link on the pull request.",
        "transition_id": "tr_github_pull_request__pull_requests",
        "next_screen_id": "scr_pull_requests"
      },
      {
        "order": 2,
        "screen_id": "scr_pull_requests",
        "action": "Review dynamic test recordings and regression results.",
        "transition_id": "tr_pull_requests__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Inspect the evidence for a failed check.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The reviewer sees dynamic and regression results with recordings and can inspect failures.",
    "success_criteria": [
      "Dynamic test recordings are visible.",
      "Regression results are listed per Test.",
      "Failures link to evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "pr_report"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_product_intelligence",
    "rank": 20,
    "name": "Review product UI/UX findings",
    "persona_ids": [
      "persona_product_designer_experience"
    ],
    "goal": "Find usability friction, visual inconsistencies and broken interactions, grounded in evidence.",
    "priority": "P2",
    "pillars": [
      "product_intelligence"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A Project with completed runs."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_workspace_overview",
        "action": "Open product insights.",
        "transition_id": "tr_workspace_overview__product_insights",
        "next_screen_id": "scr_product_insights"
      },
      {
        "order": 2,
        "screen_id": "scr_product_insights",
        "action": "Review findings on hierarchy, navigation, friction and consistency.",
        "transition_id": "tr_product_insights__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 3,
        "screen_id": "scr_run_detail",
        "action": "Open the evidence behind a finding.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The user sees evidence-backed product experience findings.",
    "success_criteria": [
      "Each finding links to evidence.",
      "Findings describe observable behavior."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "product_insights_report"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Availability and placement of product insights are not confirmed on main (assumption)."
  },
  {
    "id": "cuj_invite_teammate",
    "rank": 21,
    "name": "Invite a teammate to the Workspace",
    "persona_ids": [
      "persona_engineering_lead_seed_series_a",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Bring a teammate into the Workspace so they can review runs and evidence.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A Workspace owner or admin."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_onboarding_invite",
        "action": "Enter a teammate email and send the invite.",
        "transition_id": "tr_onboarding_invite__invitation",
        "next_screen_id": "scr_invitation"
      },
      {
        "order": 2,
        "screen_id": "scr_invitation",
        "action": "The teammate opens the invitation and accepts.",
        "transition_id": "tr_invitation__dashboard",
        "next_screen_id": "scr_dashboard"
      },
      {
        "order": 3,
        "screen_id": "scr_dashboard",
        "action": "The teammate opens the Project.",
        "transition_id": "tr_dashboard__project_flows",
        "next_screen_id": "scr_project_flows"
      },
      {
        "order": 4,
        "screen_id": "scr_project_flows",
        "action": "The teammate reviews the Project Flows.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The teammate joins the Workspace and can see its Projects.",
    "success_criteria": [
      "The invitation is delivered.",
      "Accepting adds the teammate to the Workspace."
    ],
    "evidence": [
      "screenshot_per_step"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Invites can also be sent later from Workspace settings (assumption)."
  },
  {
    "id": "cuj_password_recovery",
    "rank": 22,
    "name": "Recover access after forgetting a password",
    "persona_ids": [
      "persona_solo_founder_coding_agents",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Reset a forgotten password and sign back in.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "An existing account with a password."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_login",
        "action": "Click forgot password.",
        "transition_id": "tr_login__forgot_password",
        "next_screen_id": "scr_forgot_password"
      },
      {
        "order": 2,
        "screen_id": "scr_forgot_password",
        "action": "Enter the email and request a reset.",
        "transition_id": "tr_forgot_password__reset_password",
        "next_screen_id": "scr_reset_password"
      },
      {
        "order": 3,
        "screen_id": "scr_reset_password",
        "action": "Set a new password.",
        "transition_id": "tr_reset_password__login",
        "next_screen_id": "scr_login"
      },
      {
        "order": 4,
        "screen_id": "scr_login",
        "action": "Sign in with the new password.",
        "transition_id": "tr_login__dashboard",
        "next_screen_id": "scr_dashboard"
      },
      {
        "order": 5,
        "screen_id": "scr_dashboard",
        "action": "Confirm the dashboard loads for the account.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The user regains access and reaches the dashboard.",
    "success_criteria": [
      "A reset message is sent.",
      "The new password works.",
      "The old password no longer works."
    ],
    "evidence": [
      "screenshot_per_step"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  },
  {
    "id": "cuj_free_limit_upgrade_path",
    "rank": 23,
    "name": "Reach a Free plan limit and see the Upgrade path",
    "persona_ids": [
      "persona_solo_founder_coding_agents"
    ],
    "goal": "When the Free allowance is used, understand the limit and find the Upgrade option.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "A Free Workspace that has used its 10 Tests or 100 Runs total."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_flow_detail",
        "action": "Try to save another Test or start another run.",
        "transition_id": "tr_flow_detail__usage_billing",
        "next_screen_id": "scr_usage_billing"
      },
      {
        "order": 2,
        "screen_id": "scr_usage_billing",
        "action": "Read the limit message and click 'Upgrade'.",
        "transition_id": "tr_usage_billing__paid_plan_form",
        "next_screen_id": "scr_paid_plan_form"
      },
      {
        "order": 3,
        "screen_id": "scr_paid_plan_form",
        "action": "Enter email and billing address, then submit.",
        "transition_id": "tr_paid_plan_form__paid_plan_confirmation",
        "next_screen_id": "scr_paid_plan_confirmation"
      },
      {
        "order": 4,
        "screen_id": "scr_paid_plan_confirmation",
        "action": "Read the confirmation popup.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The limit is explained clearly, and Upgrade leads to the paid plan form and confirmation.",
    "success_criteria": [
      "The limit message states the Free allowance.",
      "Existing Tests and evidence stay viewable.",
      "Upgrade opens the email and address form."
    ],
    "evidence": [
      "screenshot_per_step",
      "network_logs"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Free is 10 Tests and 100 Runs total, with no renewal."
  },
  {
    "id": "cuj_in_app_chat",
    "rank": 24,
    "name": "Ask the in-app chat to run a check",
    "persona_ids": [
      "persona_product_designer_experience",
      "persona_solo_founder_coding_agents",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Use the QA.army chat to start a Test or ask about a run, without navigating the menus.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "ui"
    ],
    "preconditions": [
      "Signed in.",
      "CopilotKit chat available in the app."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_dashboard",
        "action": "Open the chat.",
        "transition_id": "tr_dashboard__copilotkit_chat",
        "next_screen_id": "scr_copilotkit_chat"
      },
      {
        "order": 2,
        "screen_id": "scr_copilotkit_chat",
        "action": "Ask to run a Test for a journey.",
        "transition_id": "tr_copilotkit_chat__copilotkit_chat",
        "next_screen_id": "scr_copilotkit_chat"
      },
      {
        "order": 3,
        "screen_id": "scr_copilotkit_chat",
        "action": "Open the run link returned by the chat.",
        "transition_id": "tr_copilotkit_chat__run_detail",
        "next_screen_id": "scr_run_detail"
      },
      {
        "order": 4,
        "screen_id": "scr_run_detail",
        "action": "Review the verdict and evidence.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The chat starts or finds a run and links to its verdict and evidence.",
    "success_criteria": [
      "The chat reports the exact verdict.",
      "The linked run opens with evidence."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "chat_transcript"
    ],
    "platforms": [
      "web"
    ],
    "notes": "Depends on the CopilotKit backend contracts on #535; chat placement is an assumption."
  },
  {
    "id": "cuj_oss_self_hosted_first_run",
    "rank": 25,
    "name": "Self-host QA.army and verify the first run receipt",
    "persona_ids": [
      "persona_developer_verifying_agent_prs",
      "persona_qa_engineer_regression_owner"
    ],
    "goal": "Run the open-source edition locally and verify its evidence offline.",
    "priority": "P2",
    "pillars": [
      "continuous_verification"
    ],
    "surfaces": [
      "oss",
      "cli"
    ],
    "preconditions": [
      "Docker, Node.js 24 and Git installed."
    ],
    "steps": [
      {
        "order": 1,
        "screen_id": "scr_cli_terminal",
        "action": "Clone QA-army/qa.army, run docker compose up, then 'npm run quickstart'.",
        "transition_id": "tr_cli_terminal__oss_workspace",
        "next_screen_id": "scr_oss_workspace"
      },
      {
        "order": 2,
        "screen_id": "scr_oss_workspace",
        "action": "Open the first run and inspect its evidence.",
        "transition_id": "tr_oss_workspace__cli_terminal",
        "next_screen_id": "scr_cli_terminal"
      },
      {
        "order": 3,
        "screen_id": "scr_cli_terminal",
        "action": "Verify the receipt with qa-army-verify-receipt.",
        "transition_id": null,
        "next_screen_id": null
      }
    ],
    "expected_outcome": "The self-hosted run completes and its receipt verifies offline.",
    "success_criteria": [
      "The Workspace UI loads locally.",
      "The first run has evidence.",
      "Receipt verification succeeds."
    ],
    "evidence": [
      "screenshot_per_step",
      "video_recording",
      "console_logs",
      "network_logs",
      "execution_timeline",
      "verdict",
      "offline_receipt"
    ],
    "platforms": [
      "web"
    ],
    "notes": ""
  }
];

export const CRAWLED_QA_ARMY_SCREEN_GRAPH_V0: ScreenGraphV0 = {
  "schema_version": "screen-graph.v0",
  "id": "sgr_04529f793941c31680bacf54518e7f3b",
  "app_id": "prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "run_id": "run_fcbb6a4066077a3e9ad7b6ced0944548",
  "created_at": "2026-12-16T06:31:57.995Z",
  "status": "COMPLETED",
  "start_url": "https://www.qa.army/",
  "platform": "web",
  "bounds": {
    "max_depth": 2,
    "page_budget": 6
  },
  "auth": {
    "persona_id": null,
    "test_account_id": null,
    "session_applied": false
  },
  "coverage": {
    "screens": 6,
    "edges": 5,
    "pages_visited": 6,
    "pages_deduped": 0,
    "depth_reached": 1
  },
  "screens": [
    {
      "id": "scr_0c863c126626db13e636c322f47f1dc7",
      "url": "https://www.qa.army/",
      "route": "/",
      "title": "QA.army \u2014 The Agentic QA Platform",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_619e167773f4f6810465ef0b2324719e",
        "sha256": "619e167773f4f6810465ef0b2324719e065ebecee8fee73736f5dc0963b4c988",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "86babd8b768ea29494500ff8756269a1733960a1366fbd92fddcbc3efcf9299c",
        "dom_outline": "link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|link:link:START TESTING FOR FREE|button:button:COPY AGENT PROMPT|link:link:CLI setup guide|link:link:DrinkVaritea|link:link:Shoploop|link:link:PulseRoute|link:link:CommaScale|link:link:Digital Pilot Logbook|link:link:ChronicLife|button:button:REPLAY|button:button:01 SIGNUP Create an account passed|button:button:Jump to Create an account at 0:06|button:button:ActionProvisioned disposable @qa.army inbox and submitted sign-up 4.7 s Screen: Sign-up form \u2192 verification code prompt|button:button:02 VERIFY OTP Verify the email code passed",
        "accessibility_outline": "link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|link:START TESTING FOR FREE|button:COPY AGENT PROMPT|link:CLI setup guide|link:DrinkVaritea|link:Shoploop|link:PulseRoute|link:CommaScale|link:Digital Pilot Logbook|link:ChronicLife|button:REPLAY|button:01 SIGNUP Create an account passed|button:Jump to Create an account at 0:06|button:ActionProvisioned disposable @qa.army inbox and submitted sign-up 4.7 s Screen: Sign-up form \u2192 verification code prompt|button:02 VERIFY OTP Verify the email code passed"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "START TESTING FOR FREE",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "START TESTING FOR FREE",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "COPY AGENT PROMPT",
          "selector": "#hero-copy-prompt",
          "semantic_target": "COPY AGENT PROMPT",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "CLI setup guide",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI setup guide",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "DrinkVaritea",
          "selector": null,
          "semantic_target": "DrinkVaritea",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Shoploop",
          "selector": null,
          "semantic_target": "Shoploop",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PulseRoute",
          "selector": null,
          "semantic_target": "PulseRoute",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CommaScale",
          "selector": null,
          "semantic_target": "CommaScale",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Digital Pilot Logbook",
          "selector": "a[href=\"/landing\"]",
          "semantic_target": "Digital Pilot Logbook",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ChronicLife",
          "selector": null,
          "semantic_target": "ChronicLife",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "REPLAY",
          "selector": null,
          "semantic_target": "REPLAY",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "01 SIGNUP Create an account passed",
          "selector": null,
          "semantic_target": "01 SIGNUP Create an account passed",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "Jump to Create an account at 0:06",
          "selector": null,
          "semantic_target": "Jump to Create an account at 0:06",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "ActionProvisioned disposable @qa.army inbox and submitted sign-up 4.7 s Screen: Sign-up form \u2192 verification code prompt",
          "selector": null,
          "semantic_target": "ActionProvisioned disposable @qa.army inbox and submitted sign-up 4.7 s Screen: Sign-up form \u2192 verification code prompt",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "02 VERIFY OTP Verify the email code passed",
          "selector": null,
          "semantic_target": "02 VERIFY OTP Verify the email code passed",
          "kind": "button"
        }
      ]
    },
    {
      "id": "scr_5b045b7cb67b82eec62e43b353daba53",
      "url": "https://www.qa.army/cli",
      "route": "/cli",
      "title": "QA.army CLI \u2014 Plain-language QA from your coding agent",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_2115fb33463fda5990199e0839efff34",
        "sha256": "2115fb33463fda5990199e0839efff34e7125224d43e41be71a63e31657e1246",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "7deada276e5f371937cf3ffddb323a91b8148173e97fc297e481dfaa2eaa0d91",
        "dom_outline": "link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|button:button:Copy install|link:link:Dynamic and regression testing|link:link:Read auth.md|link:link:Open OpenAPI|link:link:API health|link:link:Agent manifest|link:link:Download package|link:link:HOME|link:link:COMPARE|link:link:PRICING|link:link:RESOURCES|link:link:BLOG|link:link:DOCUMENTATION|link:link:CLI",
        "accessibility_outline": "link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|button:Copy install|link:Dynamic and regression testing|link:Read auth.md|link:Open OpenAPI|link:API health|link:Agent manifest|link:Download package|link:HOME|link:COMPARE|link:PRICING|link:RESOURCES|link:BLOG|link:DOCUMENTATION|link:CLI"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "Copy install",
          "selector": null,
          "semantic_target": "Copy install",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Dynamic and regression testing",
          "selector": "a[href=\"/github-pull-request-testing\"]",
          "semantic_target": "Dynamic and regression testing",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Read auth.md",
          "selector": "a[href=\"/auth.md\"]",
          "semantic_target": "Read auth.md",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Open OpenAPI",
          "selector": "a[href=\"/v1/openapi.json\"]",
          "semantic_target": "Open OpenAPI",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "API health",
          "selector": "a[href=\"/api/health\"]",
          "semantic_target": "API health",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Agent manifest",
          "selector": "a[href=\"/.well-known/agent.json\"]",
          "semantic_target": "Agent manifest",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Download package",
          "selector": "a[href=\"/QA-army/cli/releases/download/v0.2.16/qa-army-cli-0.2.16.tgz\"]",
          "semantic_target": "Download package",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "HOME",
          "selector": null,
          "semantic_target": "HOME",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "RESOURCES",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "RESOURCES",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "BLOG",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BLOG",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "DOCUMENTATION",
          "selector": "a[href=\"/docs\"]",
          "semantic_target": "DOCUMENTATION",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI",
          "kind": "link"
        }
      ]
    },
    {
      "id": "scr_12121f75c82966a10a8417eed3569f4a",
      "url": "https://www.qa.army/pricing",
      "route": "/pricing",
      "title": "Pricing \u2014 Free, Hobby, Startup, Boost & Dedicated VPC | QA.army",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_5bd7eaeccf0d4dcdc8233fabc6bc519d",
        "sha256": "5bd7eaeccf0d4dcdc8233fabc6bc519de0e2801bc69c1e23f7552e3e15473745",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "7631ae82ed04193702319ca1349fda541b6025a552f5657afc93c55cee8e8134",
        "dom_outline": "link:link:SKIP TO PRICING|link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|link:link:START TESTING FREE \u2192|link:link:AGPL-3.0-ONLY SELF-HOSTED \u2192|link:link:OPENDEVICEROUTER \u2192|button:button:MONTHLY|button:button:YEARLY|link:link:Get started with Hobby|link:link:Get started with Startup|link:link:Get started with Boost|link:link:Compare QA.army against other testing tools \u2192|link:link:Read pricing.md|link:link:Android and iOS testing|link:link:desktop testing|link:link:Perirun",
        "accessibility_outline": "link:SKIP TO PRICING|link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|link:START TESTING FREE \u2192|link:AGPL-3.0-ONLY SELF-HOSTED \u2192|link:OPENDEVICEROUTER \u2192|button:MONTHLY|button:YEARLY|link:Get started with Hobby|link:Get started with Startup|link:Get started with Boost|link:Compare QA.army against other testing tools \u2192|link:Read pricing.md|link:Android and iOS testing|link:desktop testing|link:Perirun"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "SKIP TO PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "SKIP TO PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "START TESTING FREE \u2192",
          "selector": "#pricing-free-cta",
          "semantic_target": "START TESTING FREE \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "AGPL-3.0-ONLY SELF-HOSTED \u2192",
          "selector": "a[href=\"/QA-army/qa.army\"]",
          "semantic_target": "AGPL-3.0-ONLY SELF-HOSTED \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "OPENDEVICEROUTER \u2192",
          "selector": null,
          "semantic_target": "OPENDEVICEROUTER \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "MONTHLY",
          "selector": "#pricing-monthly",
          "semantic_target": "MONTHLY",
          "kind": "button"
        },
        {
          "role": "button",
          "name": "YEARLY",
          "selector": "#pricing-yearly",
          "semantic_target": "YEARLY",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Get started with Hobby",
          "selector": "#pricing-hobby-cta",
          "semantic_target": "Get started with Hobby",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Get started with Startup",
          "selector": "#pricing-startup-cta",
          "semantic_target": "Get started with Startup",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Get started with Boost",
          "selector": "#pricing-boost-cta",
          "semantic_target": "Get started with Boost",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Compare QA.army against other testing tools \u2192",
          "selector": "#pricing-compare-cta",
          "semantic_target": "Compare QA.army against other testing tools \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Read pricing.md",
          "selector": "a[href=\"/pricing.md\"]",
          "semantic_target": "Read pricing.md",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Android and iOS testing",
          "selector": "a[href=\"/platforms/mobile\"]",
          "semantic_target": "Android and iOS testing",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "desktop testing",
          "selector": "a[href=\"/platforms/desktop\"]",
          "semantic_target": "desktop testing",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Perirun",
          "selector": null,
          "semantic_target": "Perirun",
          "kind": "link"
        }
      ]
    },
    {
      "id": "scr_9afcc59169a91d75ee9b1a6bc963558e",
      "url": "https://www.qa.army/blog",
      "route": "/blog",
      "title": "Blog | QA.army",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_a2b6c2f1e831ec6730111685e9d073b4",
        "sha256": "a2b6c2f1e831ec6730111685e9d073b414053af197a3d3841bb85cce65d78224",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "ac6250879d481f256c8779f40ae539a95e1e8c1af99a98e54f42fa0f56ebe236",
        "dom_outline": "link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|link:link:[01] ENGINEERING PLAYBOOK How we use QA.army at QA.army? How QA.army uses User Personas, User Intent, Scheduling, Bug Ma|link:link:[02] VERIFICATION Why QA is important QA.army doesn't just test software. It continuously verifies that users can accomp|link:link:[03] INTERFACE DESIGN Building the QA interface for agents How QA.army gives coding agents and engineers one shared cont|link:link:Home|link:link:Compare|link:link:Pricing|link:link:Resources|link:link:Blog|link:link:Documentation|link:link:CLI|link:link:Security|link:link:Privacy|link:link:Terms|button:button:DECLINE",
        "accessibility_outline": "link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|link:[01] ENGINEERING PLAYBOOK How we use QA.army at QA.army? How QA.army uses User Personas, User Intent, Scheduling, Bug Ma|link:[02] VERIFICATION Why QA is important QA.army doesn't just test software. It continuously verifies that users can accomp|link:[03] INTERFACE DESIGN Building the QA interface for agents How QA.army gives coding agents and engineers one shared cont|link:Home|link:Compare|link:Pricing|link:Resources|link:Blog|link:Documentation|link:CLI|link:Security|link:Privacy|link:Terms|button:DECLINE"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "[01] ENGINEERING PLAYBOOK How we use QA.army at QA.army? How QA.army uses User Personas, User Intent, Scheduling, Bug Ma",
          "selector": "#prelaunch-article-1",
          "semantic_target": "[01] ENGINEERING PLAYBOOK How we use QA.army at QA.army? How QA.army uses User Personas, User Intent, Scheduling, Bug Ma",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "[02] VERIFICATION Why QA is important QA.army doesn't just test software. It continuously verifies that users can accomp",
          "selector": "#prelaunch-article-2",
          "semantic_target": "[02] VERIFICATION Why QA is important QA.army doesn't just test software. It continuously verifies that users can accomp",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "[03] INTERFACE DESIGN Building the QA interface for agents How QA.army gives coding agents and engineers one shared cont",
          "selector": "#prelaunch-article-3",
          "semantic_target": "[03] INTERFACE DESIGN Building the QA interface for agents How QA.army gives coding agents and engineers one shared cont",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Home",
          "selector": null,
          "semantic_target": "Home",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Compare",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "Compare",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Pricing",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Pricing",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Resources",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "Resources",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Blog",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "Blog",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation",
          "selector": "a[href=\"/docs\"]",
          "semantic_target": "Documentation",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Security",
          "selector": "a[href=\"/security\"]",
          "semantic_target": "Security",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Privacy",
          "selector": "a[href=\"/privacy\"]",
          "semantic_target": "Privacy",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Terms",
          "selector": "a[href=\"/terms\"]",
          "semantic_target": "Terms",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "DECLINE",
          "selector": null,
          "semantic_target": "DECLINE",
          "kind": "button"
        }
      ]
    },
    {
      "id": "scr_674c35369fb6a8b850d66ce9ec427b90",
      "url": "https://www.qa.army/showcase/first-design-partner",
      "route": "/showcase/first-design-partner",
      "title": "Our first design partner: onboarding proof | QA.army",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_73eebf74d2ba6fa8a9e8593cad93b5c3",
        "sha256": "73eebf74d2ba6fa8a9e8593cad93b5c3bb7b1be7700ce192f152175ee87d1e37",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "982583355c0b28c27640cea4cd72cca045c72c659a15a3ba8e0a4d75445f3fb7",
        "dom_outline": "link:link:Skip to content|link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|link:link:Onboarding|link:link:Proof summary|link:link:Evidence notes|link:link:Try QA.army|link:link:Read the launch story \u2192|link:link:Read the machine-readable proof summary \u2192|link:link:|link:link:|link:link:Get started \u2192|link:link:Read the launch story \u2192|link:link:Home|link:link:Compare|link:link:Pricing",
        "accessibility_outline": "link:Skip to content|link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|link:Onboarding|link:Proof summary|link:Evidence notes|link:Try QA.army|link:Read the launch story \u2192|link:Read the machine-readable proof summary \u2192|link:|link:|link:Get started \u2192|link:Read the launch story \u2192|link:Home|link:Compare|link:Pricing"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "Skip to content",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "Skip to content",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Onboarding",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "Onboarding",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Proof summary",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "Proof summary",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Evidence notes",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "Evidence notes",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Try QA.army",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "Try QA.army",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Read the launch story \u2192",
          "selector": "a[href=\"/blog/first-design-partner\"]",
          "semantic_target": "Read the launch story \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Read the machine-readable proof summary \u2192",
          "selector": "a[href=\"/proof/first-design-partner.json\"]",
          "semantic_target": "Read the machine-readable proof summary \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": null,
          "kind": "link"
        },
        {
          "role": "link",
          "name": "",
          "selector": "a[href=\"/blog/one-prompt-agent-onboarding\"]",
          "semantic_target": null,
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Get started \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "Get started \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Read the launch story \u2192",
          "selector": "a[href=\"/blog/first-design-partner\"]",
          "semantic_target": "Read the launch story \u2192",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Home",
          "selector": null,
          "semantic_target": "Home",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Compare",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "Compare",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Pricing",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Pricing",
          "kind": "link"
        }
      ]
    },
    {
      "id": "scr_c9b87a26461889f5e7623c938d2c527c",
      "url": "https://www.qa.army/resources",
      "route": "/resources",
      "title": "Resources \u2014 Guides, CLI, Skills & Contracts | QA.army",
      "platform": "web",
      "screenshot": {
        "evidence_id": "evd_cfcafe5067ac56bcc786a0f74845f52b",
        "sha256": "cfcafe5067ac56bcc786a0f74845f52bc4cefd653741046db6ea8394abf7d52c",
        "media_type": "image/png"
      },
      "fingerprint": {
        "algorithm": "sha256-structural-v0",
        "value": "525941b8ee50011527675891912968141dd2300311b88263f553dee383f58f5c",
        "dom_outline": "link:link:SKIP TO RESOURCES|link:link:QA.army home|button:button:PLATFORM \u25be|link:link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:button:SOLUTIONS \u25be|link:link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:button:RESOURCES \u25be|link:link:BlogNotes and field reports from the team.|link:link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:link:ShowcaseVerified first design partner onboarding proof.|link:link:All ResourcesGuides, agent contracts, and open-source tools.|link:link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:link:Changelog \u2197What is new in each release.|link:link:COMPARE|link:link:PRICING|link:link:GET STARTED \u2192|button:button:Toggle navigation menu|link:link:CLI \u00b7 MCP \u00b7 MIT QA.army CLI & MCP Install the MIT-licensed CLI, connect Claude Code, Cursor, or Codex in one prompt, sav|link:link:DOCUMENTATION Product Documentation Quick start, Workspace isolation, GitHub and Vercel pull-request setup, managed sign|link:link:AGENT SKILL \u00b7 /SKILL.MD Test-Writing Skill The pinned plain-text contract coding agents read to write durable natural-la|link:link:AUTH CONTRACT \u00b7 /AUTH.MD Agent Authentication Register an agent identity, approve access with one browser claim link, an|link:link:REST API \u00b7 OPENAPI OpenAPI Specification Machine-readable routes for Projects, Tests, Test Groups, Runs, schedules, and|link:link:PLANS \u00b7 /PRICING.MD Public Pricing Reference Complete plan allowances, concurrency, retention, Run metering rules, and E|link:link:TOOL COMPARISONS Compare QA.army Side-by-side comparisons against Playwright, Momentic, QA.tech, Revyl, Mabl, QA Wolf, T|link:link:FIELD NOTES Engineering Blog Architecture notes on dogfooding QA.army on every pull request, agent onboarding, and real-|link:link:ONBOARDING PROOF First Design Partner Proof Verified production onboarding milestone and machine-readable proof summary,|link:link:OPEN SOURCE \u00b7 MIT QA.army Self-Hosted Run the MIT-licensed QA.army platform on your own machine or CI with local memory,|link:link:OSS DEVICE ROUTER \u00b7 MIT OpenDeviceRouter (odr) Route iOS Simulator, Android emulator, and free-tier device sessions with|link:link:GITHUB APP Pull Request & Preview Gates Connect GitHub and Vercel once to run dynamic PR-diff checks, saved regressions,|link:link:START TESTING FREE \u2192",
        "accessibility_outline": "link:SKIP TO RESOURCES|link:QA.army home|button:PLATFORM \u25be|link:Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.|link:GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.|link:Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.|link:Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.|link:App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.|link:CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.|button:SOLUTIONS \u25be|link:Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.|link:Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.|link:24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.|link:Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).|button:RESOURCES \u25be|link:BlogNotes and field reports from the team.|link:Documentation \u2197Quick start, PR gates, mobile builds, and API guides.|link:ShowcaseVerified first design partner onboarding proof.|link:All ResourcesGuides, agent contracts, and open-source tools.|link:IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.|link:CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.|link:CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.|link:Changelog \u2197What is new in each release.|link:COMPARE|link:PRICING|link:GET STARTED \u2192|button:Toggle navigation menu|link:CLI \u00b7 MCP \u00b7 MIT QA.army CLI & MCP Install the MIT-licensed CLI, connect Claude Code, Cursor, or Codex in one prompt, sav|link:DOCUMENTATION Product Documentation Quick start, Workspace isolation, GitHub and Vercel pull-request setup, managed sign|link:AGENT SKILL \u00b7 /SKILL.MD Test-Writing Skill The pinned plain-text contract coding agents read to write durable natural-la|link:AUTH CONTRACT \u00b7 /AUTH.MD Agent Authentication Register an agent identity, approve access with one browser claim link, an|link:REST API \u00b7 OPENAPI OpenAPI Specification Machine-readable routes for Projects, Tests, Test Groups, Runs, schedules, and|link:PLANS \u00b7 /PRICING.MD Public Pricing Reference Complete plan allowances, concurrency, retention, Run metering rules, and E|link:TOOL COMPARISONS Compare QA.army Side-by-side comparisons against Playwright, Momentic, QA.tech, Revyl, Mabl, QA Wolf, T|link:FIELD NOTES Engineering Blog Architecture notes on dogfooding QA.army on every pull request, agent onboarding, and real-|link:ONBOARDING PROOF First Design Partner Proof Verified production onboarding milestone and machine-readable proof summary,|link:OPEN SOURCE \u00b7 MIT QA.army Self-Hosted Run the MIT-licensed QA.army platform on your own machine or CI with local memory,|link:OSS DEVICE ROUTER \u00b7 MIT OpenDeviceRouter (odr) Route iOS Simulator, Android emulator, and free-tier device sessions with|link:GITHUB APP Pull Request & Preview Gates Connect GitHub and Vercel once to run dynamic PR-diff checks, saved regressions,|link:START TESTING FREE \u2192"
      },
      "interactive_elements": [
        {
          "role": "link",
          "name": "SKIP TO RESOURCES",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "SKIP TO RESOURCES",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "QA.army home",
          "selector": null,
          "semantic_target": "QA.army home",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "PLATFORM \u25be",
          "selector": null,
          "semantic_target": "PLATFORM \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "selector": null,
          "semantic_target": "Natural-Language TestingWrite and review web, mobile, and desktop tests in plain English.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "selector": null,
          "semantic_target": "GitHub PR & Preview GatesAutomatic regression and PR-diff dynamic checks on every commit.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "selector": null,
          "semantic_target": "Verified Fix Draft PRsOpt-in: reproduce, verify green, and open a draft PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "selector": null,
          "semantic_target": "Signup Email & OTP InboxesManaged @qa.army signup inboxes and Boost SMS numbers.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "selector": null,
          "semantic_target": "App Memory & Failure TriageReusable app context and flaky-vs-regression history with team sign-off.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI.",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "SOLUTIONS \u25be",
          "selector": null,
          "semantic_target": "SOLUTIONS \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "selector": null,
          "semantic_target": "Fast-Shipping Product TeamsShip 5\u201330 AI-authored PRs a week without manual staging bottlenecks.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "Coding Agent VerificationGive coding agents browser and mobile proof before they open a PR.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "Dedicated VPC & Sovereign EdgeIsolated VPC environments or air-gapped Perirun deployments (Talk to us).",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "RESOURCES \u25be",
          "selector": null,
          "semantic_target": "RESOURCES \u25be",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "BlogNotes and field reports from the team.",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "BlogNotes and field reports from the team.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "Documentation \u2197Quick start, PR gates, mobile builds, and API guides.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ShowcaseVerified first design partner onboarding proof.",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ShowcaseVerified first design partner onboarding proof.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "All ResourcesGuides, agent contracts, and open-source tools.",
          "selector": "a[href=\"/resources\"]",
          "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "selector": null,
          "semantic_target": "IntegrationsPlug QA.army into GitHub, Vercel, Slack, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI, API & MCPOne-prompt setup for Claude Code, Cursor, Codex, and CI.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "CompareQA.army next to Playwright, Momentic, Element34, Tricentis, and more.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "Changelog \u2197What is new in each release.",
          "selector": "a[href=\"/QA-army/qa.army/releases\"]",
          "semantic_target": "Changelog \u2197What is new in each release.",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "COMPARE",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "COMPARE",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PRICING",
          "selector": "a[href=\"/pricing\"]",
          "semantic_target": "PRICING",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GET STARTED \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "GET STARTED \u2192",
          "kind": "link"
        },
        {
          "role": "button",
          "name": "Toggle navigation menu",
          "selector": null,
          "semantic_target": "Toggle navigation menu",
          "kind": "button"
        },
        {
          "role": "link",
          "name": "CLI \u00b7 MCP \u00b7 MIT QA.army CLI & MCP Install the MIT-licensed CLI, connect Claude Code, Cursor, or Codex in one prompt, sav",
          "selector": "a[href=\"/cli\"]",
          "semantic_target": "CLI \u00b7 MCP \u00b7 MIT QA.army CLI & MCP Install the MIT-licensed CLI, connect Claude Code, Cursor, or Codex in one prompt, sav",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "DOCUMENTATION Product Documentation Quick start, Workspace isolation, GitHub and Vercel pull-request setup, managed sign",
          "selector": "a[href=\"/welcome\"]",
          "semantic_target": "DOCUMENTATION Product Documentation Quick start, Workspace isolation, GitHub and Vercel pull-request setup, managed sign",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "AGENT SKILL \u00b7 /SKILL.MD Test-Writing Skill The pinned plain-text contract coding agents read to write durable natural-la",
          "selector": "a[href=\"/skill.md\"]",
          "semantic_target": "AGENT SKILL \u00b7 /SKILL.MD Test-Writing Skill The pinned plain-text contract coding agents read to write durable natural-la",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "AUTH CONTRACT \u00b7 /AUTH.MD Agent Authentication Register an agent identity, approve access with one browser claim link, an",
          "selector": "a[href=\"/auth.md\"]",
          "semantic_target": "AUTH CONTRACT \u00b7 /AUTH.MD Agent Authentication Register an agent identity, approve access with one browser claim link, an",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "REST API \u00b7 OPENAPI OpenAPI Specification Machine-readable routes for Projects, Tests, Test Groups, Runs, schedules, and",
          "selector": "a[href=\"/v1/openapi.json\"]",
          "semantic_target": "REST API \u00b7 OPENAPI OpenAPI Specification Machine-readable routes for Projects, Tests, Test Groups, Runs, schedules, and",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "PLANS \u00b7 /PRICING.MD Public Pricing Reference Complete plan allowances, concurrency, retention, Run metering rules, and E",
          "selector": "a[href=\"/pricing.md\"]",
          "semantic_target": "PLANS \u00b7 /PRICING.MD Public Pricing Reference Complete plan allowances, concurrency, retention, Run metering rules, and E",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "TOOL COMPARISONS Compare QA.army Side-by-side comparisons against Playwright, Momentic, QA.tech, Revyl, Mabl, QA Wolf, T",
          "selector": "a[href=\"/vs\"]",
          "semantic_target": "TOOL COMPARISONS Compare QA.army Side-by-side comparisons against Playwright, Momentic, QA.tech, Revyl, Mabl, QA Wolf, T",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "FIELD NOTES Engineering Blog Architecture notes on dogfooding QA.army on every pull request, agent onboarding, and real-",
          "selector": "a[href=\"/blog/\"]",
          "semantic_target": "FIELD NOTES Engineering Blog Architecture notes on dogfooding QA.army on every pull request, agent onboarding, and real-",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "ONBOARDING PROOF First Design Partner Proof Verified production onboarding milestone and machine-readable proof summary,",
          "selector": "a[href=\"/showcase/first-design-partner\"]",
          "semantic_target": "ONBOARDING PROOF First Design Partner Proof Verified production onboarding milestone and machine-readable proof summary,",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "OPEN SOURCE \u00b7 MIT QA.army Self-Hosted Run the MIT-licensed QA.army platform on your own machine or CI with local memory,",
          "selector": "a[href=\"/QA-army/qa.army\"]",
          "semantic_target": "OPEN SOURCE \u00b7 MIT QA.army Self-Hosted Run the MIT-licensed QA.army platform on your own machine or CI with local memory,",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "OSS DEVICE ROUTER \u00b7 MIT OpenDeviceRouter (odr) Route iOS Simulator, Android emulator, and free-tier device sessions with",
          "selector": null,
          "semantic_target": "OSS DEVICE ROUTER \u00b7 MIT OpenDeviceRouter (odr) Route iOS Simulator, Android emulator, and free-tier device sessions with",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "GITHUB APP Pull Request & Preview Gates Connect GitHub and Vercel once to run dynamic PR-diff checks, saved regressions,",
          "selector": null,
          "semantic_target": "GITHUB APP Pull Request & Preview Gates Connect GitHub and Vercel once to run dynamic PR-diff checks, saved regressions,",
          "kind": "link"
        },
        {
          "role": "link",
          "name": "START TESTING FREE \u2192",
          "selector": "a[href=\"/signup\"]",
          "semantic_target": "START TESTING FREE \u2192",
          "kind": "link"
        }
      ]
    }
  ],
  "edges": [
    {
      "id": "edg_d34a026a0fed6dda7d3e4078dbdad3de",
      "from": "scr_0c863c126626db13e636c322f47f1dc7",
      "to": "scr_5b045b7cb67b82eec62e43b353daba53",
      "action": "navigate",
      "target": {
        "selector": "a[href=\"/cli\"]",
        "semantic_target": "CLI, API & MCPOne-prompt setup from Claude Code, Cursor, Codex, or CI."
      },
      "preconditions": [
        "same-origin",
        "depth:1"
      ]
    },
    {
      "id": "edg_fd5b8ea135fb1a01a8c42c4a754df186",
      "from": "scr_0c863c126626db13e636c322f47f1dc7",
      "to": "scr_12121f75c82966a10a8417eed3569f4a",
      "action": "navigate",
      "target": {
        "selector": "a[href=\"/pricing\"]",
        "semantic_target": "24/7 Production-Signal ScoutsBoost: connect any alert, log, or analytics tool to open Verified Fix Draft PRs."
      },
      "preconditions": [
        "same-origin",
        "depth:1"
      ]
    },
    {
      "id": "edg_2692e1d2c8b582c732501ac9642ef7c7",
      "from": "scr_0c863c126626db13e636c322f47f1dc7",
      "to": "scr_9afcc59169a91d75ee9b1a6bc963558e",
      "action": "navigate",
      "target": {
        "selector": "a[href=\"/blog/\"]",
        "semantic_target": "BlogNotes and field reports from the team."
      },
      "preconditions": [
        "same-origin",
        "depth:1"
      ]
    },
    {
      "id": "edg_132e3e65fbf7000a086c690bba6bd8a6",
      "from": "scr_0c863c126626db13e636c322f47f1dc7",
      "to": "scr_674c35369fb6a8b850d66ce9ec427b90",
      "action": "navigate",
      "target": {
        "selector": "a[href=\"/showcase/first-design-partner\"]",
        "semantic_target": "ShowcaseVerified first design partner onboarding proof."
      },
      "preconditions": [
        "same-origin",
        "depth:1"
      ]
    },
    {
      "id": "edg_cba0dc943eb933d1a36c79514afaf122",
      "from": "scr_0c863c126626db13e636c322f47f1dc7",
      "to": "scr_c9b87a26461889f5e7623c938d2c527c",
      "action": "navigate",
      "target": {
        "selector": "a[href=\"/resources\"]",
        "semantic_target": "All ResourcesGuides, agent contracts, and open-source tools."
      },
      "preconditions": [
        "same-origin",
        "depth:1"
      ]
    }
  ],
  "journeys": [
    {
      "id": "jny_d21e3c76079aaa1255a2e09db69babe5",
      "name": "/cli",
      "edge_ids": [
        "edg_d34a026a0fed6dda7d3e4078dbdad3de"
      ],
      "to_screen_id": "scr_5b045b7cb67b82eec62e43b353daba53"
    },
    {
      "id": "jny_0f5b4c905809a864e1028d33c34b7f1b",
      "name": "/pricing",
      "edge_ids": [
        "edg_fd5b8ea135fb1a01a8c42c4a754df186"
      ],
      "to_screen_id": "scr_12121f75c82966a10a8417eed3569f4a"
    },
    {
      "id": "jny_c1fa4e9999c4eec1330ac73690762520",
      "name": "/blog",
      "edge_ids": [
        "edg_2692e1d2c8b582c732501ac9642ef7c7"
      ],
      "to_screen_id": "scr_9afcc59169a91d75ee9b1a6bc963558e"
    },
    {
      "id": "jny_3347ad24f3cac8c43fd8de178ea5f0d1",
      "name": "/showcase/first-design-partner",
      "edge_ids": [
        "edg_132e3e65fbf7000a086c690bba6bd8a6"
      ],
      "to_screen_id": "scr_674c35369fb6a8b850d66ce9ec427b90"
    },
    {
      "id": "jny_efc451c488a5d92d460d56ef238bb703",
      "name": "/resources",
      "edge_ids": [
        "edg_cba0dc943eb933d1a36c79514afaf122"
      ],
      "to_screen_id": "scr_c9b87a26461889f5e7623c938d2c527c"
    }
  ],
  "events": [
    {
      "type": "screen_graph.started",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:31:57.995Z",
      "sequence": 1
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:01.929Z",
      "sequence": 2,
      "screen_id": "scr_0c863c126626db13e636c322f47f1dc7"
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:02.214Z",
      "sequence": 3,
      "screen_id": "scr_5b045b7cb67b82eec62e43b353daba53"
    },
    {
      "type": "screen_graph.edge_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:02.215Z",
      "sequence": 4,
      "edge_id": "edg_d34a026a0fed6dda7d3e4078dbdad3de"
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:02.632Z",
      "sequence": 5,
      "screen_id": "scr_12121f75c82966a10a8417eed3569f4a"
    },
    {
      "type": "screen_graph.edge_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:02.632Z",
      "sequence": 6,
      "edge_id": "edg_fd5b8ea135fb1a01a8c42c4a754df186"
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.131Z",
      "sequence": 7,
      "screen_id": "scr_9afcc59169a91d75ee9b1a6bc963558e"
    },
    {
      "type": "screen_graph.edge_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.131Z",
      "sequence": 8,
      "edge_id": "edg_2692e1d2c8b582c732501ac9642ef7c7"
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.555Z",
      "sequence": 9,
      "screen_id": "scr_674c35369fb6a8b850d66ce9ec427b90"
    },
    {
      "type": "screen_graph.edge_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.556Z",
      "sequence": 10,
      "edge_id": "edg_132e3e65fbf7000a086c690bba6bd8a6"
    },
    {
      "type": "screen_graph.node_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.938Z",
      "sequence": 11,
      "screen_id": "scr_c9b87a26461889f5e7623c938d2c527c"
    },
    {
      "type": "screen_graph.edge_added",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.938Z",
      "sequence": 12,
      "edge_id": "edg_cba0dc943eb933d1a36c79514afaf122"
    },
    {
      "type": "screen_graph.completed",
      "graph_id": "sgr_04529f793941c31680bacf54518e7f3b",
      "occurred_at": "2026-12-16T06:32:03.939Z",
      "sequence": 13
    }
  ],
  "error": null
};
