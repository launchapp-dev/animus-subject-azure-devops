# animus-subject-azure-devops

Azure DevOps Boards work item subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-azure-devops --signature-policy strict
```

## Configuration

Required environment:

- `AZURE_DEVOPS_ORG` (`AZURE_DEVOPS_ORGANIZATION` is accepted as an alias)
- `AZURE_DEVOPS_PROJECT`
- `AZURE_DEVOPS_PAT` (`AZURE_DEVOPS_TOKEN` is accepted as an alias)

Optional environment:

- `AZURE_DEVOPS_BASE_URL` defaults to `https://dev.azure.com`.
- `AZURE_DEVOPS_API_VERSION` defaults to `7.1`.
- `AZURE_DEVOPS_WORK_ITEM_TYPE` defaults to `Task` for create calls.
- `AZURE_DEVOPS_AREA_PATH` and `AZURE_DEVOPS_ITERATION_PATH` set create defaults.
- `AZURE_DEVOPS_READY_STATE`, `AZURE_DEVOPS_IN_PROGRESS_STATE`,
  `AZURE_DEVOPS_BLOCKED_STATE`, `AZURE_DEVOPS_DONE_STATE`, and
  `AZURE_DEVOPS_CANCELLED_STATE` map Animus statuses to Azure DevOps states.

## Subject Kind

This plugin serves `azure_devops.work_item` subjects. Subject ids are shaped as:

```text
azure_devops.work_item:42
```

The plugin reads and writes common work item fields including title, description,
state, assigned-to, tags, priority, area path, iteration path, and comments.
Raw Azure DevOps fields and relations are preserved in `custom`.
