import project from "../../../package.json";

export const checkoutVersion = project.version;
export const publishedVersion = "0.2.1";
export const installCommand = `npm i -g codepiper@${publishedVersion}`;
