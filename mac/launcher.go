// Finder launches this executable briefly. The local Node process inherits the
// advisory lock until the user chooses Exit in the browser.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const prefix = "http://127.0.0.1:"

func validURL(s string) bool {
	if !strings.HasPrefix(s, prefix) {
		return false
	}
	p, err := strconv.Atoi(strings.TrimPrefix(s, prefix))
	return err == nil && p > 0 && p <= 65535 && s == prefix+strconv.Itoa(p)
}

func launch() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	bin := filepath.Dir(exe)
	resources := filepath.Join(filepath.Dir(bin), "Resources")
	base := filepath.Join(home, "Library", "Application Support", "MeowPost")
	state := filepath.Join(base, "state")
	profile := filepath.Join(base, "profile")
	config := filepath.Join(profile, ".config", "zlib")
	for _, dir := range []string{state, config} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return "", err
		}
	}
	name := filepath.Join(base, "instance.lock")
	lock, err := os.OpenFile(name, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	deadline := time.Now().Add(35 * time.Second)
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return "", err
		}
		if time.Now().After(deadline) {
			return "", errors.New("existing service not ready")
		}
		data, _ := os.ReadFile(name)
		address := strings.TrimSpace(string(data))
		if validURL(address) {
			conn, err := net.DialTimeout("tcp", strings.TrimPrefix(address, "http://"), time.Second)
			if err == nil {
				conn.Close()
				return address, nil
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	if err = lock.Truncate(0); err != nil {
		return "", err
	}
	child := exec.Command(filepath.Join(bin, "node"), filepath.Join(resources, "server.mjs"))
	child.Dir = state
	child.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	child.ExtraFiles = []*os.File{lock}
	child.Env = []string{
		"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
		"MEOW_BROWSER_HOME=" + home, "HOME=" + profile, "ZLIB_UI_STATE_DIR=" + state, "ZLIB_UI_CONFIG_DIR=" + config,
		"ZLIB_UI_BINARY=" + filepath.Join(bin, "zlib"), "MEOW_DOWNLOADS=" + filepath.Join(home, "Downloads"),
		"NODE_USE_ENV_PROXY=1", "LANG=en_US.UTF-8",
	}
	for _, key := range []string{"TMPDIR", "USER", "LOGNAME", "TZ", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"} {
		if v, found := os.LookupEnv(key); found {
			child.Env = append(child.Env, key+"="+v)
		}
	}
	stdout, err := child.StdoutPipe()
	if err != nil {
		return "", err
	}
	defer stdout.Close()
	if err = child.Start(); err != nil {
		return "", err
	}
	ready := make(chan string, 1)
	go func() {
		lines := bufio.NewScanner(stdout)
		for lines.Scan() {
			if s, ok := strings.CutPrefix(lines.Text(), "READY "); ok && validURL(s) {
				ready <- s
				return
			}
		}
		ready <- ""
	}()
	var address string
	select {
	case address = <-ready:
	case <-time.After(30 * time.Second):
	}
	if address != "" {
		if _, err = lock.WriteAt([]byte(address+"\n"), 0); err == nil {
			child.Process.Release()
			return address, nil
		}
	}
	child.Process.Kill()
	child.Wait()
	return "", errors.New("local service failed to start")
}

func main() {
	syscall.Umask(0077)
	address, err := launch()
	if err == nil {
		err = exec.Command("/usr/bin/open", address).Run()
		if err == nil {
			return
		}
	}
	fmt.Fprintln(os.Stderr, err)
	msg := "超级喵邮局未能启动。请先完整解压，再将超级喵邮局移到应用程序文件夹后打开。"
	if validURL(address) {
		msg = "请在浏览器中打开 " + address
	}
	exec.Command("/usr/bin/osascript", "-e", "display alert \"超级喵邮局\" message \""+msg+"\"").Run()
	os.Exit(1)
}
