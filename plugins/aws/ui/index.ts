// The UI half of the AWS plugin (docs/PLUGINS.md, "The UI half"). It fills three slots: the
// section `AWS` of a project's page, where a project is bound to a profile; the list of
// bound projects under the plugin's row in Settings; and the group `AWS` of a session's
// Services panel, which shows what is live in the account of the session's project.
import type { UiPlugin } from "@spinner/ui/plugin-kit";

import { AWS_ID } from "../protocol/aws.ts";
import { AwsProject } from "./AwsProject.tsx";
import { AwsServices } from "./AwsServices.tsx";
import { AwsSettings } from "./AwsSettings.tsx";

export const plugin: UiPlugin = {
    id: AWS_ID,
    ProjectSection: AwsProject,
    SettingsSection: AwsSettings,
    ServicesSection: AwsServices,
};
