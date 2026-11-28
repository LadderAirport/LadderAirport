//go:build !linux

package panelhttp

import (
	"fmt"
	"syscall"
)

func bindToDeviceControl(iface string) func(network, address string, c syscall.RawConn) error {
	return func(_, _ string, _ syscall.RawConn) error {
		return fmt.Errorf("当前平台不支持绑定管理面出口网卡 %q", iface)
	}
}
