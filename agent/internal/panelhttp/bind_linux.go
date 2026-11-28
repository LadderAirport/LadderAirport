//go:build linux

package panelhttp

import (
	"fmt"
	"syscall"
)

func bindToDeviceControl(iface string) func(network, address string, c syscall.RawConn) error {
	return func(_, _ string, c syscall.RawConn) error {
		var bindErr error
		if err := c.Control(func(fd uintptr) {
			if err := syscall.SetsockoptString(int(fd), syscall.SOL_SOCKET, syscall.SO_BINDTODEVICE, iface); err != nil {
				bindErr = fmt.Errorf("绑定管理面出口网卡 %q 失败：%w", iface, err)
			}
		}); err != nil {
			return err
		}
		return bindErr
	}
}
