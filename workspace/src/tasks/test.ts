import path from "path";
import fsPromises from "fs/promises";
import { getUserProjectPackageJson } from "../internal/utils/packageInfo";
import {
  getUserProjectTestsFolder,
  isUserProjectTsConfigFileExists,
  isUserProjectTestsFolderExists,
} from "../internal/utils/source-files";
import { MochaOptions } from "mocha";
import { isTSProject } from "../internal/utils/typescript-support";
import * as os from 'os';
import { exec } from "child_process";
import semver from "semver";

export type TestOptionsArguments = {
  timeout: string;
  grep: string;
  jobs: number;
};

function max_num_jobs(): number {
  const cpuCores = os.cpus().length;
  const totalMemoryGB = os.totalmem() / (1024 ** 3);

  return Math.max(1, Math.min(Math.floor(cpuCores / 4), Math.floor(totalMemoryGB / 4)));
}

async function checkAptosVersion(): Promise<void> {
  return new Promise((resolve, reject) => {
    exec("pnpm exec aptos --version", (error, stdout, stderr) => {
      if (error) {
        return reject(
          new Error(
            "Failed to run pnpm exec aptos, have you installed it properly?\n" +
            "If your project uses `yarn`, you need to run `yarn add --dev @aptos-labs/aptos-cli`.\n" +
            "If your project uses `pnpm`, you need to run `pnpm add -D @aptos-labs/aptos-cli`."
          )
        );
      }

      const versionMatch = stdout.match(/aptos (\d+\.\d+\.\d+)/);

      if (!versionMatch) {
        return reject(new Error("Could not determine the Aptos CLI version."));
      }

      const version = versionMatch[1];
      const minimumVersion = "6.1.1";

      if (semver.lt(version, minimumVersion)) {
        return reject(
          new Error(
            `Aptos CLI version needs to be at least ${minimumVersion}, please run "pnpm exec aptos --update" to update.\n` +
            "You might need to restart your shell in a new window for the update to take effect."
          )
        );
      }

      console.log(`Aptos CLI version ${version} detected.`);
      resolve(); // Successfully completed the check
    });
  });
}

async function checkDockerVersion(): Promise<void> {
  return new Promise((resolve, reject) => {
    exec("docker -v", (error, stdout, stderr) => {
      if (error) {
        reject(new Error(
          "An error occurred while checking the Docker version. Ensure Docker is installed and properly set up.\n\n" +
          "If Docker is not installed, you can download and install it by following the instructions here: https://www.docker.com/get-started/"));
      } else {
        const match = stdout.trim().match(/Docker version (\d+\.\d+\.\d+)/);
        if (match) {
          console.log(`Docker version ${match[1]} detected.`);
          resolve();
        } else {
          reject(new Error(`Failed to parse Docker version. Docker output: ${stdout}`));
        }
      }
    });
  });
}

export const test = async (options: TestOptionsArguments) => {
  const userProjectPath = process.cwd();

  isUserProjectTestsFolderExists(userProjectPath);
  await checkAptosVersion();
  await checkDockerVersion();

  const { default: Mocha } = await import("mocha");

  const mochaConfig: MochaOptions = {
    timeout: options.timeout ?? 60000, // to support local testnet run, TODO improve performance
    require: [path.join(__dirname, "internal/rootHook.js")],
    parallel: true,
    grep: "",
  };

  if (isTSProject()) {
    isUserProjectTsConfigFileExists(userProjectPath);
    const mochaRequire = mochaConfig.require ?? [];
    mochaRequire.push(path.join(__dirname, "internal/register.js"));
    mochaConfig.require = mochaRequire;
  }

  if (options.grep !== undefined) {
    mochaConfig.grep = options.grep;
  }

  if (options.jobs !== undefined) {
    mochaConfig.jobs = options.jobs;
  }
  else {
    mochaConfig.jobs = max_num_jobs();
  }

  const mocha = new Mocha(mochaConfig);

  // add all user's porject test files to mocha
  const dir = await fsPromises.readdir(
    getUserProjectTestsFolder(userProjectPath)
  );
  const allTestFiles = dir.map((file) =>
    path.resolve(getUserProjectTestsFolder(userProjectPath), file)
  );
  allTestFiles.forEach((file) => mocha.addFile(file));

  // if the project is of type "module" or if there's some ESM test file,
  // we call loadFilesAsync to enable Mocha's ESM support
  const projectPackageJson = await getUserProjectPackageJson();
  const isTypeModule = projectPackageJson.type === "module";
  const hasEsmTest = allTestFiles.some((file) => file.endsWith(".mjs"));
  let testsAlreadyRun = false;
  if (isTypeModule || hasEsmTest) {
    // Because of the way the ESM cache works, loadFilesAsync doesn't work
    // correctly if used twice within the same process, so we throw an error
    // in that case
    if (testsAlreadyRun) {
      throw new Error("testsAlreadyRun");
    }
    testsAlreadyRun = true;

    // This instructs Mocha to use the more verbose file loading infrastructure
    // which supports both ESM and CJS
    await mocha.loadFilesAsync();
  }

  console.log("\nSpinning up local networks to run tests, this may take a while...");
  // run mocha
  await new Promise<number>((resolve) => {
    mocha.run(resolve);
  });

  // dispose mocha instance
  mocha.dispose();
};
