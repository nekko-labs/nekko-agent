// Published standard text-token rates. Refresh with scripts/update-model-pricing.mjs.
export const MODEL_PRICING_SNAPSHOT = {
  "source": "https://openrouter.ai/api/v1/models",
  "checkedAt": "2026-12-04",
  "models": [
    {
      "id": "qwen/qwen4-35b-a3b",
      "input": 0.06,
      "output": 0.36,
      "cacheRead": 0.003
    },
    {
      "id": "minimax/minimax-m4",
      "input": 0.8,
      "output": 3.1,
      "cacheRead": 0.05
    },
    {
      "id": "z-ai/glm-5.4",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26
    },
    {
      "id": "amazon/ergo-1.0",
      "input": 1,
      "output": 3,
      "cacheRead": 0.03
    },
    {
      "id": "stepfun/step-5",
      "input": 1,
      "output": 2.7,
      "cacheRead": 0.1
    },
    {
      "id": "inclusionai/lingsante-3.1-air-vl",
      "input": 0.06,
      "output": 0.18,
      "cacheRead": 0.012
    },
    {
      "id": "inclusionai/ling-3.2-air",
      "input": 0.5,
      "output": 1,
      "cacheRead": 0.05
    },
    {
      "id": "upstage/solar-mini-4-5",
      "input": 0.01,
      "output": 0.04,
      "cacheRead": 0.001
    },
    {
      "id": "upstage/solar-pro-4-contributor",
      "input": 0.09,
      "output": 0.36,
      "cacheRead": 0.018
    },
    {
      "id": "xiaomi/mimo-v2.6-flash-mopd",
      "input": 0.25,
      "output": 0.5,
      "cacheRead": 0.025
    },
    {
      "id": "thinkingmachines/inkling-2-mini",
      "input": 0.06,
      "output": 0.24,
      "cacheRead": 0.012
    },
    {
      "id": "radixark/daisyrose-27b",
      "input": 0.15,
      "output": 1.875,
      "cacheRead": 0.0375
    },
    {
      "id": "mistralai/pixtral-large-2502",
      "input": 2,
      "output": 6
    },
    {
      "id": "google/gemini-4-neon",
      "input": 3,
      "output": 15,
      "cacheRead": 0.15,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "openai/gpt-6.2-astra-pro",
      "input": 8,
      "output": 40,
      "cacheRead": 0.4,
      "cacheWrite": 10,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 16,
          "output": 60,
          "cacheRead": 0.8,
          "cacheWrite": 20
        }
      ]
    },
    {
      "id": "openai/gpt-6.2-astra",
      "input": 8,
      "output": 40,
      "cacheRead": 0.4,
      "cacheWrite": 10,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 16,
          "output": 60,
          "cacheRead": 0.8,
          "cacheWrite": 20
        }
      ]
    },
    {
      "id": "openai/gpt-6.2-sol-pro",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.2,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "openai/gpt-6.2-sol",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.2,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "tencent/hy4-flash",
      "input": 0.07,
      "output": 0.281,
      "cacheRead": 0.003
    },
    {
      "id": "qwen/qwen4-max",
      "input": 1.425,
      "output": 4.275,
      "cacheRead": 0.07125,
      "cacheWrite": 1.78125
    },
    {
      "id": "google/gemini-4-hydrogen",
      "input": 1.5,
      "output": 7.5,
      "cacheRead": 0.075,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "baidu/ernie-light-dt-1.0-intl",
      "input": 1.13,
      "output": 3.94,
      "cacheRead": 0.113
    },
    {
      "id": "google/gemini-4-carbon",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "cacheWrite": 0.375
    },
    {
      "id": "thinkingmachines/inkling-2-small",
      "input": 0.15,
      "output": 0.5,
      "cacheRead": 0.03
    },
    {
      "id": "anthropic/claude-fable-5.2",
      "input": 8,
      "output": 40,
      "cacheRead": 0.2,
      "cacheWrite": 10
    },
    {
      "id": "meta/muse-ember",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.004
    },
    {
      "id": "liquid/lfm-3-1.7b",
      "input": 0.08,
      "output": 0.2,
      "cacheRead": 0.02
    },
    {
      "id": "google/gemini-omni-1.2-flash",
      "input": 1.5,
      "output": 9
    },
    {
      "id": "kt/midm-k-3.0-pro",
      "input": 0.2,
      "output": 0.8,
      "cacheRead": 0.04
    },
    {
      "id": "google/gemini-omni-1.1-flash",
      "input": 1.5,
      "output": 9
    },
    {
      "id": "ricursiveai/ripple-65b-preview",
      "input": 0.2,
      "output": 0.6,
      "cacheRead": 0.02
    },
    {
      "id": "tencent/hy4",
      "input": 0.417,
      "output": 1.2505,
      "cacheRead": 0.021
    },
    {
      "id": "motif-technologies/motif-3",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.06
    },
    {
      "id": "z-ai/glm-5.3-flashx-legal",
      "input": 0.37,
      "output": 1.25,
      "cacheRead": 0.075
    },
    {
      "id": "particle-ai/particle-1",
      "input": 0.07,
      "output": 0.5,
      "cacheRead": 0.03
    },
    {
      "id": "openai/gpt-6.1-terra-pro",
      "input": 1,
      "output": 5,
      "cacheRead": 0.05,
      "cacheWrite": 1.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 2,
          "output": 7.5,
          "cacheRead": 0.1,
          "cacheWrite": 2.5
        }
      ]
    },
    {
      "id": "openai/gpt-6.1-terra",
      "input": 1,
      "output": 5,
      "cacheRead": 0.05,
      "cacheWrite": 1.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 2,
          "output": 7.5,
          "cacheRead": 0.1,
          "cacheWrite": 2.5
        }
      ]
    },
    {
      "id": "moonshotai/kimi-k3.1-pro",
      "input": 0.253,
      "output": 8.8,
      "cacheRead": 0.18
    },
    {
      "id": "minimax/minimax-m3.1-flash",
      "input": 0.075,
      "output": 0.3,
      "cacheRead": 0.0075
    },
    {
      "id": "deepseek/deepseek-v4.1-flash-1017",
      "input": 0.02,
      "output": 0.2,
      "cacheRead": 0.001
    },
    {
      "id": "elorian/glimpse",
      "input": 0.6,
      "output": 3,
      "cacheRead": 0.06
    },
    {
      "id": "reflection/beam-1.0-501b-a23b",
      "input": 0.3,
      "output": 1,
      "cacheRead": 0.04
    },
    {
      "id": "prism-ml/ternary-bonsai-2-9b",
      "input": 0.08,
      "output": 0.13,
      "cacheRead": 0.04
    },
    {
      "id": "meta/muse-spark-open",
      "input": 1.25,
      "output": 4.25,
      "cacheRead": 0.15
    },
    {
      "id": "nvidia/nemotron-3.5-super-vl",
      "input": 0.15,
      "output": 0.47,
      "cacheRead": 0.02
    },
    {
      "id": "liquid/lfm-2.5-24b-a2b",
      "input": 0.05,
      "output": 0.7,
      "cacheRead": 0.025
    },
    {
      "id": "google/gemini-4-argon",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "cacheWrite": 0.375
    },
    {
      "id": "scaledown/summarize",
      "input": 0.04,
      "output": 0
    },
    {
      "id": "scaledown/extract",
      "input": 0.04,
      "output": 0
    },
    {
      "id": "meta/muse-wonder",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2
    },
    {
      "id": "anthropic/claude-haiku-5.5",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.01,
      "cacheWrite": 0.125,
      "overrides": [
        {
          "minPromptTokens": 100000,
          "input": 0.5,
          "output": 2.5,
          "cacheRead": 0.05,
          "cacheWrite": 0.625
        }
      ]
    },
    {
      "id": "google/gemini-nano-banana-2.1",
      "input": 1.5,
      "output": 7.5
    },
    {
      "id": "mistralai/mistral-large-4-0",
      "input": 0.7,
      "output": 2.1,
      "cacheRead": 0.07
    },
    {
      "id": "inclusionai/ling-3.1-flash",
      "input": 0.3,
      "output": 0.9,
      "cacheRead": 0.06
    },
    {
      "id": "openai/gpt-6.1-sol-pro",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.2,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "openai/gpt-6.1-sol",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.2,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "anthropic/claude-sonnet-5.5",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite": 2.5
    },
    {
      "id": "perceptron/perceptron-mk1.5",
      "input": 0.15,
      "output": 1.5
    },
    {
      "id": "fireworks/ember-1",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3
    },
    {
      "id": "z-ai/glm-5.3-prime",
      "input": 1.68,
      "output": 5.28,
      "cacheRead": 0.336
    },
    {
      "id": "qwen/qwen3.8-max-prime",
      "input": 4,
      "output": 12,
      "cacheRead": 0.5
    },
    {
      "id": "aion-labs/aion-3.5-mini",
      "input": 0.7,
      "output": 1.4,
      "cacheRead": 0.18
    },
    {
      "id": "aion-labs/aion-3.5",
      "input": 3,
      "output": 6,
      "cacheRead": 0.75
    },
    {
      "id": "cohere/command-a-plus",
      "input": 0.3,
      "output": 1.5,
      "cacheRead": 0.15
    },
    {
      "id": "openai/gpt-6-luna-pro",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.01,
      "cacheWrite": 0.125,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 0.2,
          "output": 0.75,
          "cacheRead": 0.02,
          "cacheWrite": 0.25
        }
      ]
    },
    {
      "id": "openai/gpt-6-luna",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.01,
      "cacheWrite": 0.125,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 0.2,
          "output": 0.75,
          "cacheRead": 0.02,
          "cacheWrite": 0.25
        }
      ]
    },
    {
      "id": "openai/gpt-6-sol-pro",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.4,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "openai/gpt-6-sol",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 15,
          "cacheRead": 0.4,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "anthropic/claude-opus-5.5",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "cacheWrite": 5
    },
    {
      "id": "xiaomi/mimo-v2.6-pro-ultraspeed",
      "input": 4.35,
      "output": 8.7,
      "cacheRead": 0.036
    },
    {
      "id": "xiaomi/mimo-v2.6-flash",
      "input": 0.14,
      "output": 0.28,
      "cacheRead": 0.0028
    },
    {
      "id": "xiaomi/mimo-v2.6-pro",
      "input": 0.435,
      "output": 0.87,
      "cacheRead": 0.0036
    },
    {
      "id": "x-ai/grok-4.7",
      "input": 2,
      "output": 6,
      "cacheRead": 0.5,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 4,
          "output": 12,
          "cacheRead": 1
        }
      ]
    },
    {
      "id": "qwen/qwen3.8-omni-flash",
      "input": 0.15,
      "output": 0.47,
      "cacheRead": 0.016
    },
    {
      "id": "prism-ml/ternary-bonsai-2-27b",
      "input": 0.075,
      "output": 0.5,
      "cacheRead": 0.0375
    },
    {
      "id": "z-ai/glm-5.3-flashx",
      "input": 0.37,
      "output": 1.25,
      "cacheRead": 0.075
    },
    {
      "id": "inference-net/schematron-v2-turbo",
      "input": 0.03,
      "output": 0.15,
      "cacheRead": 0.03
    },
    {
      "id": "inference-net/schematron-v2-small",
      "input": 0.05,
      "output": 0.23,
      "cacheRead": 0.05
    },
    {
      "id": "sakana/fugu-ultra-v2",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 10,
          "output": 45,
          "cacheRead": 1
        }
      ]
    },
    {
      "id": "sakana/fugu-max",
      "input": 2,
      "output": 6,
      "cacheRead": 0.25
    },
    {
      "id": "inclusionai/ling-3.0-flash-vl",
      "input": 0.06,
      "output": 0.18,
      "cacheRead": 0.012
    },
    {
      "id": "deepseek/deepseek-v4.1-flash",
      "input": 0.0503,
      "output": 0.48,
      "cacheRead": 0.018
    },
    {
      "id": "openai/gpt-6-astra",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite": 12.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 20,
          "output": 75,
          "cacheRead": 2,
          "cacheWrite": 25
        }
      ]
    },
    {
      "id": "openai/gpt-6-astra-pro",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite": 12.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 20,
          "output": 75,
          "cacheRead": 2,
          "cacheWrite": 25
        }
      ]
    },
    {
      "id": "qwen/qwen3.8-max-0902",
      "input": 2,
      "output": 6,
      "cacheRead": 0.25
    },
    {
      "id": "meta/muse-spark-1.3-contributor",
      "input": 0.1,
      "output": 0.2,
      "cacheRead": 0.002
    },
    {
      "id": "meta/muse-spark-1.3",
      "input": 1.25,
      "output": 4.25,
      "cacheRead": 0.15
    },
    {
      "id": "google/gemini-3.8-flash",
      "input": 0.825,
      "output": 4.125,
      "cacheRead": 0.0825,
      "cacheWrite": 0.0416666666667
    },
    {
      "id": "anthropic/claude-fable-5.1",
      "input": 10,
      "output": 50,
      "cacheRead": 0.25,
      "cacheWrite": 12.5
    },
    {
      "id": "ibm-granite/granite-4.2-8b",
      "input": 0.06,
      "output": 0.15,
      "cacheRead": 0.015
    },
    {
      "id": "tencent/hy4-preview",
      "input": 0.7506,
      "output": 2.2509,
      "cacheRead": 0.0378
    },
    {
      "id": "qwen/qwen3.8-flash",
      "input": 0.15,
      "output": 0.47,
      "cacheRead": 0.016
    },
    {
      "id": "z-ai/glm-5.3-flash",
      "input": 0.15,
      "output": 0.5,
      "cacheRead": 0.03
    },
    {
      "id": "meta/muse-spark-1.2-contributor",
      "input": 0.1,
      "output": 0.2,
      "cacheRead": 0.002
    },
    {
      "id": "deepseek/deepseek-v4-flash-vision-exp",
      "input": 0.2156,
      "output": 0.6468,
      "cacheRead": 0.00686
    },
    {
      "id": "tencent/hy-mt2-1.8b",
      "input": 0.044,
      "output": 0.177
    },
    {
      "id": "tencent/hy-mt2-30b-a3b",
      "input": 0.074,
      "output": 0.295
    },
    {
      "id": "tencent/hy-mt2-7b",
      "input": 0.074,
      "output": 0.295
    },
    {
      "id": "z-ai/glm-5.3",
      "input": 0.0697,
      "output": 1.4,
      "cacheRead": 0.0689
    },
    {
      "id": "qwen/qwen3.8-27b",
      "input": 0.06,
      "output": 1.96,
      "cacheRead": 0.059
    },
    {
      "id": "google/gemini-3.7-flash",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "cacheWrite": 0.0416666666667
    },
    {
      "id": "bytedance-seed/seed-2-1-turbo",
      "input": 0.5,
      "output": 2.5
    },
    {
      "id": "qwen/qwen3.8-2.4t-a95b",
      "input": 2,
      "output": 6,
      "cacheRead": 0.25
    },
    {
      "id": "deepseek/deepseek-v4-pro-0813",
      "input": 0.1307,
      "output": 4.4,
      "cacheRead": 0.13
    },
    {
      "id": "x-ai/grok-4.6",
      "input": 2,
      "output": 6,
      "cacheRead": 0.5,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 4,
          "output": 12,
          "cacheRead": 1
        }
      ]
    },
    {
      "id": "nvidia/nemotron-3.5-lightning",
      "input": 0.06,
      "output": 0.16,
      "cacheRead": 0.03
    },
    {
      "id": "sakana/sakana-namazu",
      "input": 1.9,
      "output": 6,
      "cacheRead": 0.3
    },
    {
      "id": "upstage/solar-pro4",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.03
    },
    {
      "id": "meta/muse-glimmer-30b",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.04
    },
    {
      "id": "meta/muse-spark-1.2",
      "input": 1.25,
      "output": 4.25,
      "cacheRead": 0.15
    },
    {
      "id": "deepseek/deepseek-v4-flash-0731",
      "input": 0.0458,
      "output": 0.27,
      "cacheRead": 0.035
    },
    {
      "id": "thinkingmachines/inkling-small",
      "input": 0.45,
      "output": 1.2,
      "cacheRead": 0.1
    },
    {
      "id": "qwen/qwen3.7-flash",
      "input": 0.03,
      "output": 0.13,
      "cacheRead": 0.006,
      "cacheWrite": 0.038,
      "overrides": [
        {
          "minPromptTokens": 32000,
          "input": 0.1,
          "output": 0.4,
          "cacheRead": 0.02,
          "cacheWrite": 0.125
        },
        {
          "minPromptTokens": 256000,
          "input": 0.2,
          "output": 0.8,
          "cacheRead": 0.04,
          "cacheWrite": 0.25
        }
      ]
    },
    {
      "id": "anthropic/claude-opus-5",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite": 6.25
    },
    {
      "id": "inclusionai/ling-3.0-flash",
      "input": 0.021,
      "output": 0.063,
      "cacheRead": 0.0042
    },
    {
      "id": "google/gemini-3.6-flash",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "cacheWrite": 0.0416666666667
    },
    {
      "id": "google/gemini-3.5-flash-lite",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "thinkingmachines/inkling",
      "input": 1,
      "output": 4.05,
      "cacheRead": 0.17
    },
    {
      "id": "moonshotai/kimi-k3",
      "input": 0.192,
      "output": 16,
      "cacheRead": 0.182
    },
    {
      "id": "meta/muse-spark-1.1",
      "input": 1.25,
      "output": 4.25,
      "cacheRead": 0.15
    },
    {
      "id": "openai/gpt-5.6-luna-pro",
      "input": 0.2,
      "output": 1.2,
      "cacheRead": 0.02,
      "cacheWrite": 0.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 0.4,
          "output": 1.8,
          "cacheRead": 0.04,
          "cacheWrite": 0.5
        }
      ]
    },
    {
      "id": "openai/gpt-5.6-luna",
      "input": 0.2,
      "output": 1.2,
      "cacheRead": 0.02,
      "cacheWrite": 0.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 0.4,
          "output": 1.8,
          "cacheRead": 0.04,
          "cacheWrite": 0.5
        }
      ]
    },
    {
      "id": "openai/gpt-5.6-terra-pro",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 18,
          "cacheRead": 0.4,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "openai/gpt-5.6-terra",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 2.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 4,
          "output": 18,
          "cacheRead": 0.4,
          "cacheWrite": 5
        }
      ]
    },
    {
      "id": "openai/gpt-5.6-sol-pro",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "cacheWrite": 6.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 10,
          "output": 45,
          "cacheRead": 1,
          "cacheWrite": 12.5
        }
      ]
    },
    {
      "id": "openai/gpt-5.6-sol",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "cacheWrite": 6.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 10,
          "output": 45,
          "cacheRead": 1,
          "cacheWrite": 12.5
        }
      ]
    },
    {
      "id": "x-ai/grok-4.5",
      "input": 2,
      "output": 6,
      "cacheRead": 0.3,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 4,
          "output": 12,
          "cacheRead": 0.6
        }
      ]
    },
    {
      "id": "aion-labs/aion-3.0-mini",
      "input": 0.7,
      "output": 1.4,
      "cacheRead": 0.18
    },
    {
      "id": "aion-labs/aion-3.0",
      "input": 3,
      "output": 6,
      "cacheRead": 0.75
    },
    {
      "id": "tencent/hy3",
      "input": 0.0825,
      "output": 0.33,
      "cacheRead": 0.020625
    },
    {
      "id": "anthropic/claude-sonnet-5",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite": 2.5
    },
    {
      "id": "google/gemini-3.1-flash-lite-image",
      "input": 0.25,
      "output": 1.5
    },
    {
      "id": "sakana/fugu-ultra",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 10,
          "output": 45,
          "cacheRead": 1
        }
      ]
    },
    {
      "id": "google/gemini-3.1-flash-image",
      "input": 0.5,
      "output": 3
    },
    {
      "id": "google/gemini-3-pro-image",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 0.375
    },
    {
      "id": "z-ai/glm-5.2",
      "input": 0.007,
      "output": 5.8,
      "cacheRead": 0.006
    },
    {
      "id": "moonshotai/kimi-k2.7-code",
      "input": 0.63,
      "output": 3.5,
      "cacheRead": 0.15
    },
    {
      "id": "anthropic/claude-fable-5",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite": 12.5
    },
    {
      "id": "nvidia/nemotron-3-ultra-550b-a55b",
      "input": 0.5,
      "output": 2.15,
      "cacheRead": 0.1
    },
    {
      "id": "qwen/qwen3.7-plus",
      "input": 0.32,
      "output": 1.28,
      "cacheRead": 0.064,
      "cacheWrite": 0.4,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 0.96,
          "output": 3.84,
          "cacheRead": 0.192,
          "cacheWrite": 1.2
        }
      ]
    },
    {
      "id": "minimax/minimax-m3",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.06
    },
    {
      "id": "stepfun/step-3.7-flash",
      "input": 0.2,
      "output": 1.15,
      "cacheRead": 0.04
    },
    {
      "id": "anthropic/claude-opus-4.8",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite": 6.25
    },
    {
      "id": "qwen/qwen3.7-max",
      "input": 1.475,
      "output": 4.425,
      "cacheRead": 0.295,
      "cacheWrite": 1.84375
    },
    {
      "id": "google/gemini-3.5-flash",
      "input": 1.5,
      "output": 9,
      "cacheRead": 0.15,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "perceptron/perceptron-mk1",
      "input": 0.15,
      "output": 1.5
    },
    {
      "id": "google/gemini-3.1-flash-lite",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "openai/gpt-chat-latest",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5
    },
    {
      "id": "x-ai/grok-4.3",
      "input": 1.25,
      "output": 2.5,
      "cacheRead": 0.2,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 2.5,
          "output": 5,
          "cacheRead": 0.4
        }
      ]
    },
    {
      "id": "mistralai/mistral-medium-3-5",
      "input": 1.5,
      "output": 7.5
    },
    {
      "id": "qwen/qwen3.5-plus-20260420",
      "input": 0.3,
      "output": 1.8,
      "cacheWrite": 0.375,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 0.375,
          "output": 2.25,
          "cacheWrite": 0.46875
        }
      ]
    },
    {
      "id": "qwen/qwen3.6-flash",
      "input": 0.1875,
      "output": 1.125,
      "cacheWrite": 0.234375,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 0.75,
          "output": 3,
          "cacheWrite": 0.9375
        }
      ]
    },
    {
      "id": "qwen/qwen3.6-35b-a3b",
      "input": 0.12,
      "output": 0.9,
      "cacheRead": 0.108
    },
    {
      "id": "qwen/qwen3.6-27b",
      "input": 0.25,
      "output": 2,
      "cacheRead": 0.025
    },
    {
      "id": "openai/gpt-5.5-pro",
      "input": 30,
      "output": 180,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 60,
          "output": 270
        }
      ]
    },
    {
      "id": "openai/gpt-5.5",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 10,
          "output": 45,
          "cacheRead": 1
        }
      ]
    },
    {
      "id": "deepseek/deepseek-v4-pro",
      "input": 0.79782,
      "output": 1.571,
      "cacheRead": 0.2
    },
    {
      "id": "deepseek/deepseek-v4-flash",
      "input": 0.09,
      "output": 0.18,
      "cacheRead": 0.018
    },
    {
      "id": "openai/gpt-5.4-image-2",
      "input": 8,
      "output": 15,
      "cacheRead": 2
    },
    {
      "id": "moonshotai/kimi-k2.6",
      "input": 0.65,
      "output": 3.41,
      "cacheRead": 0.15
    },
    {
      "id": "anthropic/claude-opus-4.7",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite": 6.25
    },
    {
      "id": "z-ai/glm-5.1",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26
    },
    {
      "id": "google/gemma-4-26b-a4b-it",
      "input": 0.09,
      "output": 0.3,
      "cacheRead": 0.05
    },
    {
      "id": "google/gemma-4-31b-it",
      "input": 0.2,
      "output": 0.4
    },
    {
      "id": "qwen/qwen3.6-plus",
      "input": 0.325,
      "output": 1.95,
      "cacheWrite": 0.40625,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 1.3,
          "output": 3.9,
          "cacheWrite": 1.625
        }
      ]
    },
    {
      "id": "z-ai/glm-5v-turbo",
      "input": 1.2,
      "output": 4,
      "cacheRead": 0.24
    },
    {
      "id": "x-ai/grok-4.20-multi-agent",
      "input": 1.25,
      "output": 2.5,
      "cacheRead": 0.2,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 2.5,
          "output": 5,
          "cacheRead": 0.4
        }
      ]
    },
    {
      "id": "x-ai/grok-4.20",
      "input": 1.25,
      "output": 2.5,
      "cacheRead": 0.2,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 2.5,
          "output": 5,
          "cacheRead": 0.4
        }
      ]
    },
    {
      "id": "google/lyria-3-pro-preview",
      "input": 0,
      "output": 0
    },
    {
      "id": "google/lyria-3-clip-preview",
      "input": 0,
      "output": 0
    },
    {
      "id": "rekaai/reka-edge",
      "input": 0.1,
      "output": 0.1
    },
    {
      "id": "minimax/minimax-m2.7",
      "input": 0.6,
      "output": 1.8
    },
    {
      "id": "openai/gpt-5.4-nano",
      "input": 0.2,
      "output": 1.25,
      "cacheRead": 0.02
    },
    {
      "id": "openai/gpt-5.4-mini",
      "input": 0.75,
      "output": 4.5,
      "cacheRead": 0.075
    },
    {
      "id": "mistralai/mistral-small-2603",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.015
    },
    {
      "id": "z-ai/glm-5-turbo",
      "input": 1.2,
      "output": 4,
      "cacheRead": 0.24
    },
    {
      "id": "nvidia/nemotron-3-super-120b-a12b",
      "input": 0.075,
      "output": 0.4
    },
    {
      "id": "bytedance-seed/seed-2.0-lite",
      "input": 0.25,
      "output": 2,
      "overrides": [
        {
          "minPromptTokens": 128000,
          "input": 0.5,
          "output": 4
        }
      ]
    },
    {
      "id": "qwen/qwen3.5-9b",
      "input": 0.085,
      "output": 0.125,
      "cacheRead": 0.0765
    },
    {
      "id": "openai/gpt-5.4-pro",
      "input": 30,
      "output": 180,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 60,
          "output": 270
        }
      ]
    },
    {
      "id": "openai/gpt-5.4",
      "input": 2.5,
      "output": 15,
      "cacheRead": 0.25,
      "overrides": [
        {
          "minPromptTokens": 272000,
          "input": 5,
          "output": 22.5,
          "cacheRead": 0.5
        }
      ]
    },
    {
      "id": "google/gemini-3.1-flash-lite-preview",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "bytedance-seed/seed-2.0-mini",
      "input": 0.1,
      "output": 0.4,
      "overrides": [
        {
          "minPromptTokens": 128000,
          "input": 0.2,
          "output": 0.8
        }
      ]
    },
    {
      "id": "google/gemini-3.1-flash-image-preview",
      "input": 0.5,
      "output": 3
    },
    {
      "id": "qwen/qwen3.5-35b-a3b",
      "input": 0.14,
      "output": 1,
      "cacheRead": 0.05
    },
    {
      "id": "qwen/qwen3.5-27b",
      "input": 0.26,
      "output": 2.6
    },
    {
      "id": "qwen/qwen3.5-122b-a10b",
      "input": 0.26,
      "output": 2.08
    },
    {
      "id": "qwen/qwen3.5-flash-02-23",
      "input": 0.065,
      "output": 0.26
    },
    {
      "id": "google/gemini-3.1-pro-preview-customtools",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 0.375,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 4,
          "output": 18,
          "cacheRead": 0.4
        }
      ]
    },
    {
      "id": "openai/gpt-5.3-codex",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175
    },
    {
      "id": "aion-labs/aion-2.0",
      "input": 0.8,
      "output": 1.6,
      "cacheRead": 0.2
    },
    {
      "id": "google/gemini-3.1-pro-preview",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 0.375,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 4,
          "output": 18,
          "cacheRead": 0.4
        }
      ]
    },
    {
      "id": "anthropic/claude-sonnet-4.6",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite": 3.75
    },
    {
      "id": "qwen/qwen3.5-plus-02-15",
      "input": 0.26,
      "output": 1.56,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 0.325,
          "output": 1.95
        }
      ]
    },
    {
      "id": "qwen/qwen3.5-397b-a17b",
      "input": 0.5,
      "output": 3.6,
      "cacheRead": 0.3
    },
    {
      "id": "minimax/minimax-m2.5",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.06
    },
    {
      "id": "z-ai/glm-5",
      "input": 1,
      "output": 3.2,
      "cacheRead": 0.2
    },
    {
      "id": "anthropic/claude-opus-4.6",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite": 6.25
    },
    {
      "id": "qwen/qwen3-coder-next",
      "input": 0.12,
      "output": 0.8,
      "cacheRead": 0.07
    },
    {
      "id": "moonshotai/kimi-k2.5",
      "input": 0.5,
      "output": 2.5,
      "cacheRead": 0.15
    },
    {
      "id": "writer/palmyra-x5",
      "input": 0.6,
      "output": 6
    },
    {
      "id": "openai/gpt-audio",
      "input": 2.5,
      "output": 10
    },
    {
      "id": "openai/gpt-audio-mini",
      "input": 0.6,
      "output": 2.4
    },
    {
      "id": "z-ai/glm-4.7-flash",
      "input": 0.0605,
      "output": 0.4
    },
    {
      "id": "openai/gpt-5.2-codex",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175
    },
    {
      "id": "z-ai/glm-4.7",
      "input": 0.4,
      "output": 1.75,
      "cacheRead": 0.08
    },
    {
      "id": "google/gemini-3-flash-preview",
      "input": 0.5,
      "output": 3,
      "cacheRead": 0.05,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "nvidia/nemotron-3-nano-30b-a3b",
      "input": 0.06,
      "output": 0.24,
      "cacheRead": 0.012
    },
    {
      "id": "openai/gpt-5.2-chat",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175
    },
    {
      "id": "openai/gpt-5.2-pro",
      "input": 21,
      "output": 168
    },
    {
      "id": "openai/gpt-5.2",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175
    },
    {
      "id": "mistralai/devstral-2512",
      "input": 0.4,
      "output": 2,
      "cacheRead": 0.04
    },
    {
      "id": "relace/relace-search",
      "input": 1,
      "output": 3
    },
    {
      "id": "z-ai/glm-4.6v",
      "input": 0.3,
      "output": 0.9,
      "cacheRead": 0.05
    },
    {
      "id": "openai/gpt-5.1-codex-max",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125
    },
    {
      "id": "amazon/nova-2-lite-v1",
      "input": 0.3,
      "output": 2.5
    },
    {
      "id": "mistralai/ministral-14b-2512",
      "input": 0.2,
      "output": 0.2,
      "cacheRead": 0.02
    },
    {
      "id": "mistralai/ministral-8b-2512",
      "input": 0.15,
      "output": 0.15,
      "cacheRead": 0.015
    },
    {
      "id": "mistralai/ministral-3b-2512",
      "input": 0.1,
      "output": 0.1,
      "cacheRead": 0.01
    },
    {
      "id": "mistralai/mistral-large-2512",
      "input": 0.5,
      "output": 1.5,
      "cacheRead": 0.05
    },
    {
      "id": "deepseek/deepseek-v3.2",
      "input": 0.26,
      "output": 0.38,
      "cacheRead": 0.13
    },
    {
      "id": "anthropic/claude-opus-4.5",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite": 6.25
    },
    {
      "id": "google/gemini-3-pro-image-preview",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite": 0.375
    },
    {
      "id": "openai/gpt-5.1",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125
    },
    {
      "id": "openai/gpt-5.1-codex",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.13
    },
    {
      "id": "openai/gpt-5.1-codex-mini",
      "input": 0.25,
      "output": 2,
      "cacheRead": 0.03
    },
    {
      "id": "amazon/nova-premier-v1",
      "input": 2.5,
      "output": 12.5,
      "cacheRead": 0.625
    },
    {
      "id": "perplexity/sonar-pro-search",
      "input": 3,
      "output": 15
    },
    {
      "id": "mistralai/voxtral-small-24b-2507",
      "input": 0.1,
      "output": 0.3,
      "cacheRead": 0.01
    },
    {
      "id": "openai/gpt-oss-safeguard-20b",
      "input": 0.17,
      "output": 0.36,
      "cacheRead": 0.09
    },
    {
      "id": "anthropic/claude-haiku-4.5",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "cacheWrite": 1.25
    },
    {
      "id": "qwen/qwen3-vl-8b-instruct",
      "input": 0.25,
      "output": 0.75,
      "cacheRead": 0.12
    },
    {
      "id": "openai/gpt-5-image",
      "input": 10,
      "output": 10,
      "cacheRead": 1.25
    },
    {
      "id": "google/gemini-2.5-flash-image",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "qwen/qwen3-vl-30b-a3b-instruct",
      "input": 0.15,
      "output": 0.6
    },
    {
      "id": "openai/gpt-5-pro",
      "input": 15,
      "output": 120
    },
    {
      "id": "z-ai/glm-4.6",
      "input": 0.5,
      "output": 2,
      "cacheRead": 0.1
    },
    {
      "id": "anthropic/claude-sonnet-4.5",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite": 3.75,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 6,
          "output": 22.5,
          "cacheRead": 0.6,
          "cacheWrite": 7.5
        }
      ]
    },
    {
      "id": "deepseek/deepseek-v3.2-exp",
      "input": 0.27,
      "output": 0.41
    },
    {
      "id": "thedrummer/cydonia-24b-v4.1",
      "input": 0.3,
      "output": 0.5,
      "cacheRead": 0.15
    },
    {
      "id": "relace/relace-apply-3",
      "input": 0.85,
      "output": 1.25
    },
    {
      "id": "qwen/qwen3-vl-235b-a22b-instruct",
      "input": 0.21,
      "output": 1.9,
      "cacheRead": 0.1
    },
    {
      "id": "deepseek/deepseek-v3.1-terminus",
      "input": 0.27,
      "output": 1
    },
    {
      "id": "qwen/qwen3-coder-flash",
      "input": 0.195,
      "output": 0.975,
      "cacheRead": 0.039,
      "cacheWrite": 0.24375,
      "overrides": [
        {
          "minPromptTokens": 32000,
          "input": 0.325,
          "output": 1.625,
          "cacheRead": 0.065,
          "cacheWrite": 0.40625
        },
        {
          "minPromptTokens": 128000,
          "input": 0.52,
          "output": 2.6,
          "cacheRead": 0.104,
          "cacheWrite": 0.65
        }
      ]
    },
    {
      "id": "qwen/qwen3-next-80b-a3b-instruct",
      "input": 0.1,
      "output": 1.1,
      "cacheRead": 0.07
    },
    {
      "id": "nousresearch/hermes-4-405b",
      "input": 1,
      "output": 3,
      "cacheRead": 0.2
    },
    {
      "id": "deepseek/deepseek-chat-v3.1",
      "input": 0.25,
      "output": 0.95,
      "cacheRead": 0.13
    },
    {
      "id": "z-ai/glm-4.5v",
      "input": 0.6,
      "output": 1.8,
      "cacheRead": 0.11
    },
    {
      "id": "openai/gpt-5",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125
    },
    {
      "id": "openai/gpt-5-mini",
      "input": 0.25,
      "output": 2,
      "cacheRead": 0.025
    },
    {
      "id": "openai/gpt-5-nano",
      "input": 0.05,
      "output": 0.4,
      "cacheRead": 0.005
    },
    {
      "id": "openai/gpt-oss-120b",
      "input": 0.03,
      "output": 0.187,
      "cacheRead": 0.03
    },
    {
      "id": "openai/gpt-oss-20b",
      "input": 0.17,
      "output": 0.36,
      "cacheRead": 0.09
    },
    {
      "id": "anthropic/claude-opus-4.1",
      "input": 15,
      "output": 75,
      "cacheRead": 1.5,
      "cacheWrite": 18.75
    },
    {
      "id": "mistralai/codestral-2508",
      "input": 0.3,
      "output": 0.9,
      "cacheRead": 0.03
    },
    {
      "id": "qwen/qwen3-coder-30b-a3b-instruct",
      "input": 0.07,
      "output": 0.28
    },
    {
      "id": "qwen/qwen3-30b-a3b-instruct-2507",
      "input": 0.1,
      "output": 0.3,
      "cacheRead": 0.1
    },
    {
      "id": "z-ai/glm-4.5",
      "input": 0.6,
      "output": 2.2,
      "cacheRead": 0.11
    },
    {
      "id": "z-ai/glm-4.5-air",
      "input": 0.2,
      "output": 1.1,
      "cacheRead": 0.03
    },
    {
      "id": "qwen/qwen3-coder",
      "input": 0.3,
      "output": 1,
      "cacheRead": 0.1
    },
    {
      "id": "bytedance/ui-tars-1.5-7b",
      "input": 0.1,
      "output": 0.2,
      "cacheRead": 0.1
    },
    {
      "id": "google/gemini-2.5-flash-lite",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.01,
      "cacheWrite": 0.0833333333333
    },
    {
      "id": "qwen/qwen3-235b-a22b-2507",
      "input": 0.14,
      "output": 0.8,
      "cacheRead": 0.05
    },
    {
      "id": "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      "input": 0.2,
      "output": 0.9
    },
    {
      "id": "tngtech/deepseek-r1t2-chimera",
      "input": 1,
      "output": 2.625,
      "cacheRead": 0.02
    },
    {
      "id": "morph/morph-v3-large",
      "input": 0.9,
      "output": 1.9
    },
    {
      "id": "morph/morph-v3-fast",
      "input": 0.8,
      "output": 1.2
    },
    {
      "id": "mistralai/mistral-small-3.2-24b-instruct",
      "input": 0.075,
      "output": 0.2
    },
    {
      "id": "openai/o3-pro",
      "input": 20,
      "output": 80
    },
    {
      "id": "google/gemini-2.5-pro-preview",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "cacheWrite": 0.375,
      "overrides": [
        {
          "minPromptTokens": 200000,
          "input": 2.5,
          "output": 15,
          "cacheRead": 0.25
        }
      ]
    },
    {
      "id": "deepseek/deepseek-r1-0528",
      "input": 0.5,
      "output": 2.15,
      "cacheRead": 0.35
    },
    {
      "id": "meta-llama/llama-guard-4-12b",
      "input": 0.18,
      "output": 0.18
    },
    {
      "id": "qwen/qwen3-30b-a3b",
      "input": 0.12,
      "output": 0.5
    },
    {
      "id": "qwen/qwen3-14b",
      "input": 0.12,
      "output": 0.24
    },
    {
      "id": "qwen/qwen3-32b",
      "input": 0.08,
      "output": 0.28
    },
    {
      "id": "openai/o3",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5
    },
    {
      "id": "openai/gpt-4.1",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5
    },
    {
      "id": "openai/gpt-4.1-mini",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.1
    },
    {
      "id": "openai/gpt-4.1-nano",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.03
    },
    {
      "id": "meta-llama/llama-4-maverick",
      "input": 0.35,
      "output": 1,
      "cacheRead": 0.17
    },
    {
      "id": "meta-llama/llama-4-scout",
      "input": 0.1,
      "output": 0.3
    },
    {
      "id": "deepseek/deepseek-chat-v3-0324",
      "input": 0.25,
      "output": 1
    },
    {
      "id": "mistralai/mistral-small-3.1-24b-instruct",
      "input": 0.351,
      "output": 0.555
    },
    {
      "id": "google/gemma-3-4b-it",
      "input": 0.05,
      "output": 0.1
    },
    {
      "id": "google/gemma-3-12b-it",
      "input": 0.05,
      "output": 0.15
    },
    {
      "id": "cohere/command-a",
      "input": 2.5,
      "output": 10
    },
    {
      "id": "rekaai/reka-flash-3",
      "input": 0.1,
      "output": 0.2
    },
    {
      "id": "google/gemma-3-27b-it",
      "input": 0.08,
      "output": 0.45,
      "cacheRead": 0.04
    },
    {
      "id": "thedrummer/skyfall-36b-v2",
      "input": 0.55,
      "output": 0.8,
      "cacheRead": 0.25
    },
    {
      "id": "perplexity/sonar-reasoning-pro",
      "input": 2,
      "output": 8
    },
    {
      "id": "perplexity/sonar-pro",
      "input": 3,
      "output": 15
    },
    {
      "id": "perplexity/sonar-deep-research",
      "input": 2,
      "output": 8
    },
    {
      "id": "mistralai/mistral-saba",
      "input": 0.2,
      "output": 0.6,
      "cacheRead": 0.02
    },
    {
      "id": "aion-labs/aion-rp-llama-3.1-8b",
      "input": 0.8,
      "output": 1.6
    },
    {
      "id": "qwen/qwen2.5-vl-72b-instruct",
      "input": 0.8,
      "output": 1,
      "cacheRead": 0.4
    },
    {
      "id": "qwen/qwen-plus",
      "input": 0.26,
      "output": 0.78,
      "cacheRead": 0.052,
      "cacheWrite": 0.325,
      "overrides": [
        {
          "minPromptTokens": 256000,
          "input": 0.78,
          "output": 2.34,
          "cacheRead": 0.156,
          "cacheWrite": 0.975
        }
      ]
    },
    {
      "id": "mistralai/mistral-small-24b-instruct-2501",
      "input": 0.05,
      "output": 0.08
    },
    {
      "id": "perplexity/sonar",
      "input": 1,
      "output": 1
    },
    {
      "id": "microsoft/phi-4",
      "input": 0.07,
      "output": 0.14
    },
    {
      "id": "deepseek/deepseek-chat",
      "input": 0.2574,
      "output": 1.0287
    },
    {
      "id": "cohere/command-r7b-12-2024",
      "input": 0.0375,
      "output": 0.15
    },
    {
      "id": "meta-llama/llama-3.3-70b-instruct",
      "input": 0.59,
      "output": 0.79,
      "cacheRead": 0.295
    },
    {
      "id": "amazon/nova-lite-v1",
      "input": 0.06,
      "output": 0.24
    },
    {
      "id": "amazon/nova-micro-v1",
      "input": 0.035,
      "output": 0.14
    },
    {
      "id": "amazon/nova-pro-v1",
      "input": 0.8,
      "output": 3.2
    },
    {
      "id": "openai/gpt-4o-2024-11-20",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25
    },
    {
      "id": "mistralai/mistral-large-2407",
      "input": 2,
      "output": 6,
      "cacheRead": 0.2
    },
    {
      "id": "qwen/qwen-2.5-coder-32b-instruct",
      "input": 0.66,
      "output": 1
    },
    {
      "id": "thedrummer/unslopnemo-12b",
      "input": 0.4,
      "output": 0.4
    },
    {
      "id": "anthracite-org/magnum-v4-72b",
      "input": 2.5,
      "output": 5,
      "cacheRead": 2.5
    },
    {
      "id": "meta-llama/llama-3.2-3b-instruct",
      "input": 0.05,
      "output": 0.33
    },
    {
      "id": "qwen/qwen-2.5-72b-instruct",
      "input": 0.36,
      "output": 0.4
    },
    {
      "id": "cohere/command-r-08-2024",
      "input": 0.15,
      "output": 0.6
    },
    {
      "id": "cohere/command-r-plus-08-2024",
      "input": 2.5,
      "output": 10
    },
    {
      "id": "sao10k/l3-lunaris-8b",
      "input": 0.04,
      "output": 0.05
    },
    {
      "id": "openai/gpt-4o-2024-08-06",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25
    },
    {
      "id": "meta-llama/llama-3.1-70b-instruct",
      "input": 0.72,
      "output": 0.72
    },
    {
      "id": "meta-llama/llama-3.1-8b-instruct",
      "input": 0.05,
      "output": 0.08,
      "cacheRead": 0.025
    },
    {
      "id": "mistralai/mistral-nemo",
      "input": 0.029,
      "output": 0.03
    },
    {
      "id": "openai/gpt-4o-mini",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075
    },
    {
      "id": "openai/gpt-4o-mini-2024-07-18",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075
    },
    {
      "id": "google/gemma-2-27b-it",
      "input": 0.65,
      "output": 0.65
    },
    {
      "id": "openai/gpt-4o",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25
    },
    {
      "id": "openai/gpt-4o-2024-05-13",
      "input": 5,
      "output": 15
    },
    {
      "id": "mistralai/mixtral-8x22b-instruct",
      "input": 2,
      "output": 6,
      "cacheRead": 0.2
    },
    {
      "id": "mistralai/mistral-large",
      "input": 2,
      "output": 6,
      "cacheRead": 0.2
    },
    {
      "id": "openai/gpt-3.5-turbo-0613",
      "input": 1,
      "output": 2
    },
    {
      "id": "openai/gpt-3.5-turbo-16k",
      "input": 3,
      "output": 4
    },
    {
      "id": "mancer/weaver",
      "input": 0.3,
      "output": 0.5,
      "cacheRead": 0.3
    },
    {
      "id": "undi95/remm-slerp-l2-13b",
      "input": 0.3,
      "output": 0.5,
      "cacheRead": 0.2
    },
    {
      "id": "gryphe/mythomax-l2-13b",
      "input": 0.3,
      "output": 0.5,
      "cacheRead": 0.2
    },
    {
      "id": "openai/gpt-4",
      "input": 30,
      "output": 60
    },
    {
      "id": "openrouter/free",
      "input": 0,
      "output": 0
    }
  ]
} as const;
