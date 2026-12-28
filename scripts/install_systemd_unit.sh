#!/bin/bash
# install_systemd_unit.sh - install the unit of squirrelevant in the session of the user.
#
# The unit runs the gateway on the loopback interface of the machine. It starts with the
# session of the user and it never relies on the startup script of the machine.
#
# The gateway holds no key: the unit carries no key and no secrets store, because the key
# of the caller travels with the call and belongs to the next hop.
#
# usage:
#   install_systemd_unit.sh [--config <path>] [--unit <name>] [--entry <path>]
#                            [--node <path>] [--no-start] [--print-unit] [--remove]
#
# The script records in the tools registry of the machine that the unit owns the service, so that
# Claude Code and wotter ask systemd for it instead of starting a second process.
#
# The places:
#   --config <path>   the configuration of the process
#                      (default: ~/.config/squirrelevant/config.json; the configuration that
#                      the tool ships is copied there when the file does not exist)
#   --unit <name>     the name of the unit (default: squirrelevant)
#   --entry <path>    the built entry of the tool (default: the build of this checkout)
#   --node <path>     the node of the machine (default: the node of the path)
#   --no-start        install the unit without starting it
#   --print-unit      print the unit on the standard output and change nothing
#   --remove          stop and delete the unit; squirrelevant owns its service again

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${script_dir}/../../lib/service_unit_owner.sh"
repo_root="$(cd "${script_dir}/../../.." && pwd)"
tool_root="${repo_root}/08_devOps_projects/squirrelevant"

config_path="${HOME}/.config/squirrelevant/config.json"
unit_name="squirrelevant"
entry_path="${tool_root}/dist/src/cli.js"
node_path="$(command -v node)"
start_it="yes"
print_it="no"
remove_it="no"

while [[ $# -gt 0 ]]; do
	case "$1" in
	--config)
		config_path="$2"
		shift 2
		;;
	--unit)
		unit_name="$2"
		shift 2
		;;
	--entry)
		entry_path="$2"
		shift 2
		;;
	--node)
		node_path="$2"
		shift 2
		;;
	--no-start)
		start_it="no"
		shift
		;;
	--print-unit)
		print_it="yes"
		shift
		;;
	--remove)
		remove_it="yes"
		shift
		;;
	*)
		printf 'install_systemd_unit.sh does not know the argument "%s"\n' "$1" >&2
		exit 2
		;;
	esac
done

if [[ ! -f "${entry_path}" ]]; then
	printf 'the build of squirrelevant is missing: %s - run "npm run build" in %s\n' \
		"${entry_path}" "${tool_root}" >&2
	exit 1
fi

unit_dir="${HOME}/.config/systemd/user"
unit_file="${unit_dir}/${unit_name}.service"

if [[ "${remove_it}" == "yes" ]]; then
	remove_service_unit "${node_path}" squirrelevant "${unit_name}"
	exit 0
fi

# The unit of the user session. It names the configuration of the developer, in which the
# switch of the developer lives, and it carries no key: the gateway holds none.
unit_text="$(
	printf '[Unit]\n'
	printf 'Description=squirrelevant - the gateway in front of the model providers\n'
	printf 'After=network.target\n'
	printf '\n'
	printf '[Service]\n'
	printf 'Type=simple\n'
	printf 'ExecStart=%s %s serve --config %s\n' "${node_path}" "${entry_path}" "${config_path}"
	printf 'Restart=on-failure\n'
	printf 'RestartSec=5\n'
	printf '\n'
	printf '[Install]\n'
	printf 'WantedBy=default.target\n'
)"

if [[ "${print_it}" == "yes" ]]; then
	printf '%s\n' "${unit_text}"
	exit 0
fi

# The configuration of the process: the file of the developer, else the one of the tool.
if [[ ! -f "${config_path}" ]]; then
	mkdir -p "$(dirname "${config_path}")"
	cp "${tool_root}/config/default.json" "${config_path}"
	printf 'the configuration %s was created from the one of the tool\n' "${config_path}"
fi

mkdir -p "${unit_dir}"
printf '%s\n' "${unit_text}" >"${unit_file}"

systemctl --user daemon-reload
systemctl --user enable "${unit_name}.service"
record_unit_as_owner "${node_path}" squirrelevant "${unit_name}"

if [[ "${start_it}" == "no" ]]; then
	printf 'the unit %s.service is installed and enabled; it was not started\n' "${unit_name}"
	exit 0
fi

# The process refuses to start without a configuration it can load. The check tells why
# before the unit fails.
if ! "${node_path}" "${entry_path}" check --config "${config_path}"; then
	printf 'the unit %s.service was installed, but the process refuses to start\n' "${unit_name}" >&2
	exit 1
fi

systemctl --user restart "${unit_name}.service"
systemctl --user status "${unit_name}.service" --no-pager
